import { Response } from 'express';
import { pool } from '../config/database.js';
import { AuthRequest } from '../middleware/auth.js';
import { parseLimitOffsetPagination, parseStatusFilter } from '../utils/pagination.js';

const LEAVE_BALANCE_COLUMNS = `
  lb.id, lb.faculty_id, lb.leave_type_id, lb.year, lb.balance, lb.reserved, lb.last_updated
`;

const LEAVE_LIST_COLUMNS = `
  la.id, la.faculty_id, la.leave_type_id, la.start_date, la.end_date, la.total_days,
  la.leave_category, la.reason, la.is_during_exam, la.contact_during_leave, la.remarks,
  la.status, la.reviewer_id, la.review_reason, la.reviewed_at, la.created_at
`;

const LEAVE_DETAIL_COLUMNS = `
  la.id, la.faculty_id, la.leave_type_id, la.form_id, la.start_date, la.end_date,
  la.total_days, la.leave_category, la.reason, la.is_during_exam, la.contact_during_leave,
  la.remarks, la.attachments, la.payload, la.status, la.reviewer_id, la.review_reason,
  la.reviewed_at, la.deleted_at, la.created_at, la.updated_at
`;

const LEAVE_ADJUSTMENT_COLUMNS = `
  ladj.id, ladj.leave_application_id, ladj.adjustment_date, ladj.period,
  ladj.subject_code, ladj.class_section, ladj.room_no, ladj.alternate_faculty_id,
  ladj.confirmation_status, ladj.remarks, ladj.confirmed_at, ladj.created_at
`;

const ALLOWED_LEAVE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
type AllowedLeaveStatus = (typeof ALLOWED_LEAVE_STATUSES)[number];
const ALLOWED_LEAVE_STATUS_SET = new Set<string>(ALLOWED_LEAVE_STATUSES);
const ALLOWED_LEAVE_CATEGORIES = ['FULL_DAY', 'HALF_DAY', 'HOURLY'] as const;
type AllowedLeaveCategory = (typeof ALLOWED_LEAVE_CATEGORIES)[number];
const ALLOWED_LEAVE_CATEGORY_SET = new Set<string>(ALLOWED_LEAVE_CATEGORIES);
const ADJUSTMENT_BATCH_SIZE = 500;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const HOURS_PER_WORKDAY = 8;
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export const parseStrictIsoDateUtc = (value: unknown): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const match = ISO_DATE_REGEX.exec(value);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const date = new Date(utcMs);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return utcMs;
};

const parseStrictNumber = (value: unknown): number | null => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

export const validateAndComputeLeaveDays = (input: {
  start_date?: unknown;
  end_date?: unknown;
  leave_category?: unknown;
  total_days?: unknown;
  hours?: unknown;
}): { totalDays?: number; leaveCategory?: AllowedLeaveCategory; error?: string } => {
  const startUtcMs = parseStrictIsoDateUtc(input.start_date);
  const endUtcMs = parseStrictIsoDateUtc(input.end_date);

  if (startUtcMs === null || endUtcMs === null) {
    return { error: 'Invalid start_date or end_date. Expected valid YYYY-MM-DD dates' };
  }

  if (endUtcMs < startUtcMs) {
    return { error: 'end_date cannot be earlier than start_date' };
  }

  let normalizedCategory: AllowedLeaveCategory = 'FULL_DAY';
  if (
    input.leave_category !== undefined &&
    input.leave_category !== null &&
    input.leave_category !== ''
  ) {
    if (typeof input.leave_category !== 'string') {
      return { error: 'Invalid leave_category. Allowed values: FULL_DAY, HALF_DAY, HOURLY' };
    }
    const candidate = input.leave_category.trim().toUpperCase();
    if (!ALLOWED_LEAVE_CATEGORY_SET.has(candidate)) {
      return { error: 'Invalid leave_category. Allowed values: FULL_DAY, HALF_DAY, HOURLY' };
    }
    normalizedCategory = candidate as AllowedLeaveCategory;
  }

  const inclusiveDays = Math.round((endUtcMs - startUtcMs) / MS_PER_DAY) + 1;
  let computedTotalDays: number;

  if (normalizedCategory === 'FULL_DAY') {
    computedTotalDays = inclusiveDays;
  } else if (normalizedCategory === 'HALF_DAY') {
    if (inclusiveDays !== 1) {
      return { error: 'HALF_DAY leave must start and end on the same date' };
    }
    computedTotalDays = 0.5;
  } else {
    if (inclusiveDays !== 1) {
      return { error: 'HOURLY leave must start and end on the same date' };
    }
    const parsedHours = parseStrictNumber(input.hours);
    if (parsedHours === null || parsedHours <= 0 || parsedHours > HOURS_PER_WORKDAY) {
      return {
        error: `HOURLY leave requires a valid positive hours value up to ${HOURS_PER_WORKDAY} hours`
      };
    }
    computedTotalDays = Number((parsedHours / HOURS_PER_WORKDAY).toFixed(4));
  }

  if (!Number.isFinite(computedTotalDays) || computedTotalDays <= 0) {
    return { error: 'Computed total_days must be greater than zero' };
  }

  if (input.total_days !== undefined && input.total_days !== null && input.total_days !== '') {
    const clientTotalDays = parseStrictNumber(input.total_days);
    if (clientTotalDays === null || clientTotalDays <= 0) {
      return { error: 'total_days must be a positive number' };
    }
    if (Math.abs(clientTotalDays - computedTotalDays) > 1e-4) {
      return {
        error: `total_days (${clientTotalDays}) does not match the computed leave duration (${computedTotalDays})`
      };
    }
  }

  return { totalDays: computedTotalDays, leaveCategory: normalizedCategory };
};

const parseLeaveStatusFilter = (
  statusQuery: unknown
): { statuses?: AllowedLeaveStatus[]; error?: string } => {
  if (statusQuery === undefined) {
    return { statuses: [...ALLOWED_LEAVE_STATUSES] };
  }

  let rawParts: string[];
  if (typeof statusQuery === 'string') {
    rawParts = statusQuery.split(',');
  } else if (
    Array.isArray(statusQuery) &&
    statusQuery.every((item): item is string => typeof item === 'string')
  ) {
    rawParts = statusQuery.flatMap((item) => item.split(','));
  } else {
    return { error: 'Invalid status parameter. Allowed values: PENDING, APPROVED, REJECTED' };
  }

  const normalized = rawParts
    .map((part) => part.trim().toUpperCase())
    .filter((part) => part.length > 0);

  if (normalized.length === 0) {
    return { error: 'Invalid status parameter. Allowed values: PENDING, APPROVED, REJECTED' };
  }

  const invalidStatuses = normalized.filter((status) => !ALLOWED_LEAVE_STATUS_SET.has(status));
  if (invalidStatuses.length > 0) {
    return {
      error: `Invalid status value(s): ${invalidStatuses.join(', ')}. Allowed values: PENDING, APPROVED, REJECTED`
    };
  }

  return { statuses: Array.from(new Set(normalized)) as AllowedLeaveStatus[] };
};

const attachAdjustmentsToLeaves = async (
  rows: any[],
  options: { includeAlternateDepartment?: boolean } = {}
): Promise<void> => {
  if (rows.length === 0) {
    return;
  }

  const leaveIds = Array.from(new Set(rows.map((row) => row.id)));
  const adjustmentsByLeaveId = new Map<number, any[]>();
  const alternateColumns = options.includeAlternateDepartment
    ? `f.name as alternate_faculty_name, f.designation as alternate_designation,
                f.email as alternate_email, f.department as alternate_department`
    : `f.name as alternate_faculty_name, f.designation as alternate_designation, f.email as alternate_email`;

  for (let i = 0; i < leaveIds.length; i += ADJUSTMENT_BATCH_SIZE) {
    const batchIds = leaveIds.slice(i, i + ADJUSTMENT_BATCH_SIZE);
    const placeholders = batchIds.map(() => '?').join(', ');
    const [adjustments]: any = await pool.execute(
      `SELECT ${LEAVE_ADJUSTMENT_COLUMNS}, ${alternateColumns}
         FROM leave_adjustments ladj
         JOIN faculty f ON ladj.alternate_faculty_id = f.id
         WHERE ladj.leave_application_id IN (${placeholders})
         ORDER BY ladj.adjustment_date, ladj.period`,
      batchIds
    );

    for (const adjustment of adjustments) {
      const leaveAdjustments = adjustmentsByLeaveId.get(adjustment.leave_application_id);
      if (leaveAdjustments) {
        leaveAdjustments.push(adjustment);
      } else {
        adjustmentsByLeaveId.set(adjustment.leave_application_id, [adjustment]);
      }
    }
  }

  for (const row of rows) {
    row.adjustments = adjustmentsByLeaveId.get(row.id) ?? [];
  }
};

export const getLeaveBalance = async (req: AuthRequest, res: Response) => {
  try {
    const [rows] = await pool.execute(
      `SELECT ${LEAVE_BALANCE_COLUMNS}, lt.name, lt.code, lt.description,
              lr.accrual_rate, lr.accrual_period, lr.max_balance,
              (lb.balance - lb.reserved) as available
       FROM leave_balances lb 
       JOIN leave_types lt ON lb.leave_type_id = lt.id 
       LEFT JOIN faculty f ON lb.faculty_id = f.id
       LEFT JOIN leave_rules lr ON lr.faculty_type_id = f.faculty_type_id AND lr.leave_type_id = lt.id
       WHERE lb.faculty_id = ? AND lb.year = YEAR(CURDATE())`,
      [req.user!.id]
    );
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const applyLeave = async (req: AuthRequest, res: Response) => {
  const {
    leave_type_id, start_date, end_date, total_days, reason,
    leave_category = 'FULL_DAY', is_during_exam = false,
    contact_during_leave, remarks, attachments, adjustments = [], hours
  } = req.body ?? {};

  const validation = validateAndComputeLeaveDays({
    start_date,
    end_date,
    leave_category,
    total_days,
    hours
  });

  if (validation.error || validation.totalDays === undefined || !validation.leaveCategory) {
    return res.status(400).json({ error: validation.error || 'Invalid leave application dates' });
  }

  const computedTotalDays = validation.totalDays;
  const normalizedCategory = validation.leaveCategory;

  const connection = await pool.getConnection();
  
  try {
    await connection.beginTransaction();
    
    const [result]: any = await connection.execute(
      `CALL sp_apply_leave(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, @leave_id, @result)`,
      [req.user!.id, leave_type_id, start_date, end_date, computedTotalDays, reason, 
       normalizedCategory, is_during_exam, contact_during_leave, remarks, 
       attachments ? JSON.stringify(attachments) : null]
    );
    
    const [rows]: any = await connection.execute(
      `SELECT @leave_id as leave_id, @result as result`
    );
    const { leave_id: leaveId, result: outcome } = rows[0];
    
    const errorMessages: Record<string, string> = {
      'SUCCESS': 'Leave application submitted successfully',
      'INVALID_DAYS': 'Invalid leave dates or total days must be greater than zero',
      'INSUFFICIENT_BALANCE': 'Insufficient leave balance',
      'PROBATION_PERIOD': 'You are in probation period and not eligible for this leave type',
      'MIN_SERVICE_NOT_MET': 'Minimum service period not met for this leave type',
      'GENDER_NOT_ELIGIBLE': 'This leave type is not applicable for your gender',
      'OVERLAPPING_LEAVE': 'You have overlapping leave applications'
    };
    
    if (outcome === 'SUCCESS' && leaveId) {
      if (Array.isArray(adjustments) && adjustments.length > 0) {
        const placeholders = adjustments.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
        const values: any[] = [];
        for (const adj of adjustments) {
          values.push(
            leaveId,
            adj.date,
            adj.period,
            adj.subject,
            adj.class_section,
            adj.room_no,
            adj.alternate_faculty_id,
            adj.remarks
          );
        }
        await connection.execute(
          `INSERT INTO leave_adjustments 
           (leave_application_id, adjustment_date, period, subject_code, class_section, room_no, alternate_faculty_id, remarks)
           VALUES ${placeholders}`,
          values
        );
      }
      
      await connection.commit();
      res.json({ message: errorMessages[outcome], leave_id: leaveId });
    } else {
      await connection.rollback();
      res.status(400).json({ error: errorMessages[outcome] || 'Leave application failed' });
    }
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const getLeaveApplications = async (req: AuthRequest, res: Response) => {
  try {
    const query = req.query ?? {};
    const hasPagination = query.limit !== undefined || query.offset !== undefined;
    const { limit, offset } = parseLimitOffsetPagination(query, 50);
    const statuses = parseStatusFilter(query.status, ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']);

    let whereClause = `WHERE la.faculty_id = ?`;
    const params: any[] = [req.user!.id];

    if (statuses.length > 0) {
      whereClause += ` AND la.status IN (${statuses.map(() => '?').join(', ')})`;
      params.push(...statuses);
    } else {
      whereClause += ` AND la.status != 'DELETED'`;
    }

    const rowsQuery = pool.execute(
      `SELECT ${LEAVE_LIST_COLUMNS}, lt.name as leave_type, lt.code as leave_code, f.name as reviewer_name
       FROM leave_applications la
       JOIN leave_types lt ON la.leave_type_id = lt.id
       LEFT JOIN faculty f ON la.reviewer_id = f.id
       ${whereClause}
       ORDER BY la.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    let rows: any[];
    let total: number;
    if (hasPagination) {
      const [[[countRow]], [fetchedRows]]: any = await Promise.all([
        pool.execute(
          `SELECT COUNT(*) as total FROM leave_applications la ${whereClause}`,
          params
        ),
        rowsQuery
      ]);
      total = Number(countRow?.total ?? 0);
      rows = fetchedRows;
    } else {
      const [fetchedRows]: any = await rowsQuery;
      rows = fetchedRows;
      total = rows.length;
    }

    await attachAdjustmentsToLeaves(rows, { includeAlternateDepartment: false });

    if (typeof res.setHeader === 'function') {
      res.setHeader('X-Total-Count', String(total));
    }
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const updateLeaveStatus = async (req: AuthRequest, res: Response) => {
  const connection = await pool.getConnection();
  
  try {
    const { id } = req.params;
    const { status, reason } = req.body;
    
    if (!reason || reason.trim() === '') {
      return res.status(400).json({ error: 'Reason is required for approval/rejection' });
    }
    

    
    await connection.beginTransaction();
    
    const [[leave]]: any = await connection.execute(
      `SELECT status FROM leave_applications WHERE id = ?`,
      [id]
    );
    
    if (!leave || leave.status !== 'PENDING') {
      await connection.rollback();
      return res.status(400).json({ error: 'Leave application not found or already processed' });
    }
    
    await connection.execute(
      `CALL sp_update_leave_status(?, ?, ?, ?)`,
      [id, req.user!.id, status, reason]
    );
    
    await connection.execute(
      `INSERT INTO admin_logs (admin_id, action_type, resource_type, resource_id, payload, ip_address)
       VALUES (?, ?, 'leave_application', ?, ?, ?)`,
      [
        req.user!.id,
        status === 'APPROVED' ? 'LEAVE_APPROVE' : 'LEAVE_REJECT',
        id,
        JSON.stringify({ before: { status: 'PENDING' }, after: { status }, reason }),
        req.ip
      ]
    );
    
    await connection.commit();
    res.json({ message: `Leave ${status.toLowerCase()} successfully` });
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const getPendingLeaves = async (req: AuthRequest, res: Response) => {
  try {
    const query = req.query ?? {};
    const { statuses, error } = parseLeaveStatusFilter(query.status);
    if (error || !statuses) {
      return res.status(400).json({ error });
    }

    const hasPagination = query.limit !== undefined || query.offset !== undefined;
    const { limit, offset } = parseLimitOffsetPagination(query, 50);
    const statusPlaceholders = statuses.map(() => '?').join(', ');

    const rowsQuery = pool.execute(
      `SELECT ${LEAVE_LIST_COLUMNS}, lt.name as leave_type, lt.code as leave_code,
              f.name as faculty_name, f.department, f.designation, f.employee_id,
              ft.category as faculty_category,
              r.name as reviewer_name
       FROM leave_applications la
       JOIN leave_types lt ON la.leave_type_id = lt.id
       JOIN faculty f ON la.faculty_id = f.id
       JOIN faculty_types ft ON f.faculty_type_id = ft.id
       LEFT JOIN faculty r ON la.reviewer_id = r.id
       WHERE la.status IN (${statusPlaceholders})
       ORDER BY FIELD(la.status, 'PENDING', 'APPROVED', 'REJECTED'), la.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      statuses
    );

    let rows: any[];
    if (hasPagination) {
      const [[statusCountRows], [fetchedRows]]: any = await Promise.all([
        pool.execute(
          `SELECT la.status, COUNT(*) as count
           FROM leave_applications la
           WHERE la.status IN ('PENDING', 'APPROVED', 'REJECTED')
           GROUP BY la.status`
        ),
        rowsQuery
      ]);
      rows = fetchedRows;

      const counts: Record<string, number> = { PENDING: 0, APPROVED: 0, REJECTED: 0 };
      for (const row of statusCountRows) {
        counts[row.status] = Number(row.count);
      }

      const total = statuses.reduce((sum, st) => sum + (counts[st] || 0), 0);

      if (typeof res.setHeader === 'function') {
        res.setHeader('X-Total-Count', String(total));
        res.setHeader('X-Pending-Count', String(counts.PENDING));
        res.setHeader('X-Approved-Count', String(counts.APPROVED));
        res.setHeader('X-Rejected-Count', String(counts.REJECTED));
      }
    } else {
      const [fetchedRows]: any = await rowsQuery;
      rows = fetchedRows;

      if (typeof res.setHeader === 'function') {
        res.setHeader('X-Total-Count', String(rows.length));
      }
    }

    await attachAdjustmentsToLeaves(rows, { includeAlternateDepartment: true });

    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getLeaveHistory = async (req: AuthRequest, res: Response) => {
  try {
    const [rows] = await pool.execute(
      `SELECT lah.id, lah.faculty_id, lah.leave_type_id, lah.accrual_date, lah.accrual_amount,
              lah.total_balance_after, lah.note, lah.created_at, lt.name as leave_type, lt.code
       FROM leave_accrual_history lah
       JOIN leave_types lt ON lah.leave_type_id = lt.id
       WHERE lah.faculty_id = ?
       ORDER BY lah.accrual_date DESC
       LIMIT 100`,
      [req.user!.id]
    );
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getLeaveEligibility = async (req: AuthRequest, res: Response) => {
  try {
    const [rows] = await pool.execute(
      `SELECT * FROM v_faculty_leave_availability WHERE faculty_id = ? AND year = YEAR(CURDATE())`,
      [req.user!.id]
    );
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const triggerMonthlyAccrual = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user!.role !== 'SUPER_ADMIN' && req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    
    await pool.execute('CALL sp_monthly_leave_accrual()');
    res.json({ message: 'Monthly leave accrual completed successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const triggerYearlyAccrual = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user!.role !== 'SUPER_ADMIN' && req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    
    await pool.execute('CALL sp_yearly_leave_accrual()');
    res.json({ message: 'Yearly leave accrual completed successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const triggerCarryForward = async (req: AuthRequest, res: Response) => {
  try {
    if (req.user!.role !== 'SUPER_ADMIN' && req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    
    await pool.execute('CALL sp_carry_forward_leaves()');
    res.json({ message: 'Leave carry forward completed successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getAlternateFaculty = async (req: AuthRequest, res: Response) => {
  try {
    const { department } = req.query;
    
    const [rows] = await pool.execute(
      `SELECT f.id, f.name, f.designation, f.department, f.email, ft.category
       FROM faculty f
       JOIN faculty_types ft ON f.faculty_type_id = ft.id
       WHERE f.active = TRUE AND f.approved = TRUE 
         AND ft.category = 'Teaching'
         AND f.id != ?
         ${department ? 'AND f.department = ?' : ''}
       ORDER BY f.department, f.name`,
      department ? [req.user!.id, department] : [req.user!.id]
    );
    
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const confirmAdjustment = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { status, remarks } = req.body;
    
    const [result]: any = await pool.execute(
      `UPDATE leave_adjustments 
       SET confirmation_status = ?, remarks = ?, confirmed_at = CURRENT_TIMESTAMP
       WHERE id = ? AND alternate_faculty_id = ?`,
      [status, remarks, id, req.user!.id]
    );
    
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Adjustment not found or unauthorized' });
    }
    
    res.json({ message: `Adjustment ${status.toLowerCase()} successfully` });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getMyAdjustments = async (req: AuthRequest, res: Response) => {
  try {
    const [rows] = await pool.execute(
      `SELECT ${LEAVE_ADJUSTMENT_COLUMNS}, la.start_date, la.end_date, la.reason, la.status as leave_status,
              f.name as applicant_name, f.department as applicant_department, f.designation as applicant_designation,
              lt.name as leave_type
       FROM leave_adjustments ladj
       JOIN leave_applications la ON ladj.leave_application_id = la.id
       JOIN faculty f ON la.faculty_id = f.id
       JOIN leave_types lt ON la.leave_type_id = lt.id
       WHERE ladj.alternate_faculty_id = ?
       ORDER BY ladj.adjustment_date DESC, ladj.confirmation_status ASC`,
      [req.user!.id]
    );
    
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

const LEAVE_REVIEWER_ROLES = new Set(['ADMIN', 'SUPER_ADMIN', 'HOD']);

const parsePositiveIntId = (value: unknown): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

export const getLeaveDetails = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const leaveId = parsePositiveIntId(req.params.id);
    if (leaveId === null) {
      return res.status(400).json({ error: 'Invalid leave application ID' });
    }
    
    const [[leave]]: any = await pool.execute(
      `SELECT ${LEAVE_DETAIL_COLUMNS}, lt.name as leave_type, lt.code as leave_code,
              f.name as faculty_name, f.employee_id, f.department, f.designation, f.email,
              ft.category as faculty_category,
              r.name as reviewer_name
       FROM leave_applications la
       JOIN leave_types lt ON la.leave_type_id = lt.id
       JOIN faculty f ON la.faculty_id = f.id
       JOIN faculty_types ft ON f.faculty_type_id = ft.id
       LEFT JOIN faculty r ON la.reviewer_id = r.id
       WHERE la.id = ?`,
      [leaveId]
    );
    
    if (!leave) {
      return res.status(404).json({ error: 'Leave application not found' });
    }

    const isOwner = leave.faculty_id != null && Number(leave.faculty_id) === Number(req.user.id);
    const isAuthorizedReviewer = LEAVE_REVIEWER_ROLES.has(req.user.role);
    if (!isOwner && !isAuthorizedReviewer) {
      return res.status(403).json({ error: 'Unauthorized' });
    }
    
    const [adjustments] = await pool.execute(
      `SELECT ${LEAVE_ADJUSTMENT_COLUMNS}, f.name as alternate_faculty_name, f.designation as alternate_designation,
              f.email as alternate_email, f.department as alternate_department
       FROM leave_adjustments ladj
       JOIN faculty f ON ladj.alternate_faculty_id = f.id
       WHERE ladj.leave_application_id = ?
       ORDER BY ladj.adjustment_date, ladj.period`,
      [leaveId]
    );
    
    leave.adjustments = adjustments;
    res.json(leave);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const deleteLeaveApplication = async (req: AuthRequest, res: Response) => {
  const connection = await pool.getConnection();
  
  try {
    const { id } = req.params;
    
    await connection.beginTransaction();
    
    const [[leave]]: any = await connection.execute(
      `SELECT faculty_id, leave_type_id, total_days, status FROM leave_applications WHERE id = ? FOR UPDATE`,
      [id]
    );
    
    if (!leave) {
      await connection.rollback();
      return res.status(404).json({ error: 'Leave application not found' });
    }
    
    if (leave.faculty_id !== req.user!.id) {
      await connection.rollback();
      return res.status(403).json({ error: 'Unauthorized' });
    }
    
    if (leave.status !== 'PENDING') {
      await connection.rollback();
      return res.status(400).json({ error: 'Only pending applications can be deleted' });
    }
    
    await connection.execute(
      `UPDATE leave_applications SET status = 'DELETED', deleted_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [id]
    );
    
    await connection.execute(
      `UPDATE leave_balances SET reserved = reserved - ? WHERE faculty_id = ? AND leave_type_id = ? AND year = YEAR(CURDATE())`,
      [leave.total_days, leave.faculty_id, leave.leave_type_id]
    );
    
    await connection.commit();
    res.json({ message: 'Leave application deleted successfully' });
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const updateFacultyLeaveBalance = async (req: AuthRequest, res: Response) => {
  const connection = await pool.getConnection();
  
  try {
    const { faculty_id, leave_type_id, new_balance, reason } = req.body;
    
    if (!reason || reason.trim() === '') {
      return res.status(400).json({ error: 'Reason is required' });
    }
    
    await connection.beginTransaction();
    
    const [[faculty]]: any = await connection.execute(
      `SELECT id, name FROM faculty WHERE id = ? AND active = TRUE`,
      [faculty_id]
    );
    
    if (!faculty) {
      await connection.rollback();
      return res.status(404).json({ error: 'Faculty not found' });
    }
    
    const [[leaveType]]: any = await connection.execute(
      `SELECT id, name FROM leave_types WHERE id = ?`,
      [leave_type_id]
    );
    
    if (!leaveType) {
      await connection.rollback();
      return res.status(404).json({ error: 'Leave type not found' });
    }
    
    await connection.execute(
      `CALL sp_admin_update_leave_balance(?, ?, ?, ?, ?)`,
      [faculty_id, leave_type_id, new_balance, req.user!.id, reason]
    );
    
    await connection.commit();
    res.json({ message: 'Leave balance updated successfully' });
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const getFacultyLeaveBalance = async (req: AuthRequest, res: Response) => {
  try {
    const { facultyId } = req.params;
    
    const [rows] = await pool.execute(
      `SELECT ${LEAVE_BALANCE_COLUMNS}, lt.name, lt.code, lt.description,
              lr.accrual_rate, lr.accrual_period, lr.max_balance,
              (lb.balance - lb.reserved) as available
       FROM leave_balances lb 
       JOIN leave_types lt ON lb.leave_type_id = lt.id 
       LEFT JOIN faculty f ON lb.faculty_id = f.id
       LEFT JOIN leave_rules lr ON lr.faculty_type_id = f.faculty_type_id AND lr.leave_type_id = lt.id
       WHERE lb.faculty_id = ? AND lb.year = YEAR(CURDATE())`,
      [facultyId]
    );
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

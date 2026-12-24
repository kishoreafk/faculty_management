import { Response } from 'express';
import { pool } from '../config/database.js';
import { AuthRequest, invalidateAuthStatusCache } from '../middleware/auth.js';
import { SAFE_FACULTY_COLUMNS } from '../utils/facultyColumns.js';
import { parseLimitOffsetPagination, parseStatusFilter } from '../utils/pagination.js';
import {
  canAssignRole,
  canManageTargetRole,
  getCallerLiveRole,
  getTargetUserWithRole,
  isSameUser,
  normalizeRole
} from '../utils/roleHierarchy.js';

const FACULTY_SAFE_LIST_COLUMNS = `
  f.id, f.employee_id, f.name, f.email, f.role_id, f.faculty_type_id,
  f.department, f.designation, f.doj, f.gender, f.experience_years,
  f.qualification, f.approved, f.active, f.assigned_timetable_file_id, f.created_at
`;

export const getPendingFaculty = async (req: AuthRequest, res: Response) => {
  try {
    const { limit, offset } = parseLimitOffsetPagination(req.query, 50);
    const statuses = parseStatusFilter(req.query.status, ['PENDING', 'APPROVED', 'INACTIVE']);

    let whereClause = 'WHERE f.approved = FALSE AND f.active = TRUE';
    if (statuses.length === 1 && statuses[0] === 'APPROVED') {
      whereClause = 'WHERE f.approved = TRUE AND f.active = TRUE';
    } else if (statuses.length === 1 && statuses[0] === 'INACTIVE') {
      whereClause = 'WHERE f.active = FALSE';
    }

    const [[{ total }]]: any = await pool.execute(
      `SELECT COUNT(*) as total FROM faculty f ${whereClause}`
    );

    const [rows] = await pool.execute(
      `SELECT ${SAFE_FACULTY_COLUMNS}, ft.name as faculty_type_name
       FROM faculty f
       JOIN faculty_types ft ON f.faculty_type_id = ft.id
       ${whereClause}
       ORDER BY f.created_at ASC
       LIMIT ${limit} OFFSET ${offset}`
    );

    res.setHeader('X-Total-Count', String(total));
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const approveFaculty = async (req: AuthRequest, res: Response) => {
  const connection = await pool.getConnection();
  
  try {
    const { id } = req.params;
    const { role } = req.body || {};
    
    await connection.beginTransaction();

    const callerRole = await getCallerLiveRole(connection, req.user?.id);
    if (!callerRole) {
      await connection.rollback();
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    const targetUser = await getTargetUserWithRole(connection, id, { forUpdate: true });
    if (!targetUser) {
      await connection.rollback();
      return res.status(404).json({ error: 'User not found' });
    }

    if (!canManageTargetRole(callerRole, targetUser.role_name)) {
      await connection.rollback();
      return res.status(403).json({ error: 'Insufficient permissions to approve this user' });
    }

    const requestedRole = role ? normalizeRole(role) : 'FACULTY';
    const [roleResult]: any = await connection.execute('SELECT id, name FROM roles WHERE name = ?', [requestedRole]);
    if (roleResult.length === 0) {
      await connection.rollback();
      return res.status(400).json({ error: 'Invalid role' });
    }

    if (!canAssignRole(callerRole, roleResult[0].name)) {
      await connection.rollback();
      return res.status(403).json({ error: 'Insufficient permissions to assign this role' });
    }

    if (targetUser.approved) {
      await connection.rollback();
      return res.status(400).json({ error: 'User already approved' });
    }

    const role_id = roleResult[0].id;
    
    await connection.execute(`UPDATE faculty SET approved = TRUE, role_id = ? WHERE id = ?`, [role_id, id]);
    
    await connection.execute(
      `INSERT INTO admin_logs (admin_id, action_type, resource_type, resource_id, payload, ip_address)
       VALUES (?, 'FACULTY_APPROVE', 'faculty', ?, ?, ?)`,
      [req.user!.id, id, JSON.stringify({ approved: true, role_id }), req.ip ?? null]
    );
    
    await connection.commit();
    invalidateAuthStatusCache(id);
    res.json({ message: 'Faculty approved and leave balances initialized' });
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const rejectFaculty = async (req: AuthRequest, res: Response) => {
  const connection = await pool.getConnection();
  
  try {
    const { id } = req.params;
    const { reason } = req.body || {};
    
    await connection.beginTransaction();

    const callerRole = await getCallerLiveRole(connection, req.user?.id);
    if (!callerRole) {
      await connection.rollback();
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    const targetUser = await getTargetUserWithRole(connection, id, { forUpdate: true });
    if (!targetUser) {
      await connection.rollback();
      return res.status(404).json({ error: 'User not found' });
    }

    if (isSameUser(req.user?.id, targetUser.id)) {
      await connection.rollback();
      return res.status(403).json({ error: 'Cannot reject your own account' });
    }

    if (!canManageTargetRole(callerRole, targetUser.role_name)) {
      await connection.rollback();
      return res.status(403).json({ error: 'Insufficient permissions to reject this user' });
    }

    if (targetUser.approved) {
      await connection.rollback();
      return res.status(400).json({ error: 'Cannot reject already approved user' });
    }
    
    await connection.execute(`UPDATE faculty SET active = FALSE WHERE id = ?`, [id]);
    
    await connection.execute(
      `INSERT INTO admin_logs (admin_id, action_type, resource_type, resource_id, payload, reason, ip_address)
       VALUES (?, 'FACULTY_REJECT', 'faculty', ?, ?, ?, ?)`,
      [req.user!.id, id, JSON.stringify({ approved: false }), reason || 'Registration rejected', req.ip ?? null]
    );
    
    await connection.commit();
    invalidateAuthStatusCache(id);
    res.json({ message: 'Faculty registration rejected' });
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const getAllFaculty = async (req: AuthRequest, res: Response) => {
  try {
    const { limit, offset } = parseLimitOffsetPagination(req.query, 100);
    const statuses = parseStatusFilter(req.query.status, ['PENDING', 'APPROVED', 'ACTIVE', 'INACTIVE']);

    let whereClause = 'WHERE f.active = TRUE';
    if (statuses.length === 1) {
      if (statuses[0] === 'PENDING') {
        whereClause = 'WHERE f.approved = FALSE AND f.active = TRUE';
      } else if (statuses[0] === 'APPROVED') {
        whereClause = 'WHERE f.approved = TRUE AND f.active = TRUE';
      } else if (statuses[0] === 'INACTIVE') {
        whereClause = 'WHERE f.active = FALSE';
      }
    }

    const [[{ total }]]: any = await pool.execute(
      `SELECT COUNT(*) as total FROM faculty f ${whereClause}`
    );

    const [rows] = await pool.execute(
      `SELECT ${SAFE_FACULTY_COLUMNS}, ft.name as faculty_type_name, r.name as role_name
       FROM faculty f
       JOIN faculty_types ft ON f.faculty_type_id = ft.id
       JOIN roles r ON f.role_id = r.id
       ${whereClause}
       ORDER BY f.name
       LIMIT ${limit} OFFSET ${offset}`
    );

    res.setHeader('X-Total-Count', String(total));
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getFacultyTypes = async (req: AuthRequest, res: Response) => {
  try {
    const [rows] = await pool.execute(
      `SELECT id, name, category, description, active, created_at FROM faculty_types WHERE active = TRUE`
    );
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

import { Response } from 'express';
import { pool } from '../config/database.js';
import { AuthRequest } from '../middleware/auth.js';
import { parsePagePagination } from '../utils/pagination.js';
import { buildPrefixLikePattern } from '../utils/searchQuery.js';

const ADMIN_LOG_LIST_COLUMNS = `
  al.id, al.admin_id, al.action_type, al.resource_type, al.resource_id,
  al.reason, al.ip_address, al.user_agent, al.created_at
`;

const ADMIN_LOG_DETAIL_COLUMNS = `
  al.id, al.admin_id, al.action_type, al.resource_type, al.resource_id,
  al.payload, al.before_state, al.after_state, al.reason,
  al.ip_address, al.user_agent, al.created_at
`;

export const getAdminLogs = async (req: AuthRequest, res: Response) => {
  try {
    const { adminId, action_type, resource_type, from, to } = req.query;
    const { page, pageSize, limit, offset } = parsePagePagination(req.query, 50);

    let whereClause = `WHERE 1=1`;
    const params: any[] = [];

    if (adminId) {
      whereClause += ` AND al.admin_id = ?`;
      params.push(adminId);
    }

    if (resource_type) {
      whereClause += ` AND al.resource_type = ?`;
      params.push(resource_type);
    }
    const actionTypePrefix = buildPrefixLikePattern(action_type);
    if (actionTypePrefix) {
      whereClause += ` AND al.action_type LIKE ?`;
      params.push(actionTypePrefix);
    }

    if (from) {
      whereClause += ` AND al.created_at >= ?`;
      params.push(from);
    }

    if (to) {
      whereClause += ` AND al.created_at <= ?`;
      params.push(to);
    }
    const countQuery = `SELECT COUNT(*) as total
       FROM admin_logs al
       ${whereClause}`;
    const listQuery = `SELECT ${ADMIN_LOG_LIST_COLUMNS}, f.name as admin_name, f.email as admin_email
       FROM admin_logs al
       LEFT JOIN faculty f ON f.id = al.admin_id
       ${whereClause}
       ORDER BY al.created_at DESC LIMIT ${limit} OFFSET ${offset}`;

    const [[[{ total }]], [items]] = await Promise.all([
      pool.execute(countQuery, [...params]),
      pool.execute(listQuery, [...params])
    ]) as any;
    res.json({
      total,
      page,
      pageSize,
      items
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getLogById = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const [logs]: any = await pool.execute(
      `SELECT ${ADMIN_LOG_DETAIL_COLUMNS}, f.name as admin_name, f.email as admin_email
       FROM admin_logs al
       LEFT JOIN faculty f ON f.id = al.admin_id
       WHERE al.id = ?`,
      [id]
    );

    if (logs.length === 0) {
      return res.status(404).json({ error: 'Log not found' });
    }

    res.json(logs[0]);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

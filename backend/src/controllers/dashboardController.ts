import { Response } from 'express';
import { pool } from '../config/database.js';
import { AuthRequest } from '../middleware/auth.js';
import { parseLimitOffsetPagination, parseStatusFilter } from '../utils/pagination.js';

export const getDashboardSummary = async (req: AuthRequest, res: Response) => {
  try {
    const facultyId = req.user!.id;
    const role = req.user!.role;

    const leaveBalancesQuery = pool.execute(
      `SELECT lb.leave_type_id, lt.code, lt.name, lb.year, lb.balance, lb.reserved, 
              (lb.balance - lb.reserved) AS available
       FROM leave_balances lb
       JOIN leave_types lt ON lt.id = lb.leave_type_id
       WHERE lb.faculty_id = ? AND lb.year = YEAR(CURDATE())`,
      [facultyId]
    );

    let leaveBalances;
    let productCount;
    let leaveCount;
    let facultyCount = { count: 0 };

    if (role === 'ADMIN' || role === 'SUPER_ADMIN') {
      const [
        leaveBalancesResult,
        productCountResult,
        leaveCountResult,
        facultyCountResult
      ] = await Promise.all([
        leaveBalancesQuery,
        pool.execute(
          `SELECT COUNT(*) as count FROM product_requests WHERE status = 'PENDING'`
        ),
        pool.execute(
          `SELECT COUNT(*) as count FROM leave_applications WHERE status = 'PENDING'`
        ),
        pool.execute(
          `SELECT COUNT(*) as count FROM faculty WHERE approved = FALSE AND active = TRUE`
        )
      ]) as any;

      [leaveBalances] = leaveBalancesResult;
      [[productCount]] = productCountResult;
      [[leaveCount]] = leaveCountResult;
      [[facultyCount]] = facultyCountResult;
    } else {
      const [
        leaveBalancesResult,
        productCountResult,
        leaveCountResult
      ] = await Promise.all([
        leaveBalancesQuery,
        pool.execute(
          `SELECT COUNT(*) as count FROM product_requests WHERE faculty_id = ? AND status = 'PENDING'`,
          [facultyId]
        ),
        pool.execute(
          `SELECT COUNT(*) as count FROM leave_applications WHERE faculty_id = ? AND status = 'PENDING'`,
          [facultyId]
        )
      ]) as any;

      [leaveBalances] = leaveBalancesResult;
      [[productCount]] = productCountResult;
      [[leaveCount]] = leaveCountResult;
    }

    res.json({
      facultyId,
      leaveBalances,
      pendingProductRequestsCount: productCount.count,
      pendingLeaveCount: leaveCount.count,
      pendingFacultyCount: facultyCount.count
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getNotificationCount = async (req: AuthRequest, res: Response) => {
  try {
    const role = req.user!.role;
    
    if (role === 'ADMIN' || role === 'SUPER_ADMIN') {
      const [
        [[pendingLeaves]],
        [[pendingProducts]],
        [[pendingFaculty]]
      ] = await Promise.all([
        pool.execute(
          `SELECT COUNT(*) as count FROM leave_applications WHERE status = 'PENDING'`
        ),
        pool.execute(
          `SELECT COUNT(*) as count FROM product_requests WHERE status = 'PENDING'`
        ),
        pool.execute(
          `SELECT COUNT(*) as count FROM faculty WHERE approved = FALSE AND active = TRUE`
        )
      ]) as any;
      
      res.json({
        total: pendingLeaves.count + pendingProducts.count + pendingFaculty.count,
        pendingLeaves: pendingLeaves.count,
        pendingProducts: pendingProducts.count,
        pendingFaculty: pendingFaculty.count
      });
    } else {
      res.json({ total: 0 });
    }
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getNotifications = async (req: AuthRequest, res: Response) => {
  try {
    const role = req.user!.role;
    const query = req.query ?? {};
    const { limit, offset } = parseLimitOffsetPagination(query, 50);
    const statuses = parseStatusFilter(query.status, ['PENDING', 'APPROVED', 'REJECTED']);
    const targetStatus = statuses.length > 0 ? statuses[0] : 'PENDING';
    const subQueryLimit = Math.min(limit + offset, 100);

    if (role === 'ADMIN' || role === 'SUPER_ADMIN') {
      const [
        [leaves],
        [products],
        [faculty]
      ] = await Promise.all([
        pool.execute(
          `SELECT la.id, la.faculty_id, f.name as faculty_name, la.leave_type_id, lt.name as leave_type,
                  la.start_date, la.end_date, la.total_days, la.created_at, 'LEAVE' as type
           FROM leave_applications la
           JOIN faculty f ON la.faculty_id = f.id
           JOIN leave_types lt ON la.leave_type_id = lt.id
           WHERE la.status = ?
           ORDER BY la.created_at DESC
           LIMIT ${subQueryLimit}`,
          [targetStatus]
        ),
        pool.execute(
          `SELECT pr.id, pr.faculty_id, f.name as faculty_name, pr.item_name, pr.quantity,
                  pr.reason, pr.created_at, 'PRODUCT' as type
           FROM product_requests pr
           JOIN faculty f ON pr.faculty_id = f.id
           WHERE pr.status = ?
           ORDER BY pr.created_at DESC
           LIMIT ${subQueryLimit}`,
          [targetStatus]
        ),
        targetStatus === 'PENDING'
          ? pool.execute(
              `SELECT f.id, f.name as faculty_name, f.email, f.department, ft.name as faculty_type,
                      f.created_at, 'USER' as type
               FROM faculty f
               JOIN faculty_types ft ON f.faculty_type_id = ft.id
               WHERE f.approved = FALSE AND f.active = TRUE
               ORDER BY f.created_at DESC
               LIMIT ${subQueryLimit}`
            )
          : Promise.resolve([[]])
      ]) as any;

      const merged = [...leaves, ...products, ...faculty].sort((a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
      const notifications = merged.slice(offset, offset + limit);

      res.json({ notifications, total: merged.length });
    } else {
      res.json({ notifications: [], total: 0 });
    }
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

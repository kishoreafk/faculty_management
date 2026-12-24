import test, { describe, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/database.js';
import routes from '../src/routes/index.js';
import { clearAuthStatusCache } from '../src/middleware/auth.js';
import {
  ROLE_RANK,
  canAssignRole,
  canManageTargetRole,
  getRoleRank,
  isSameUser
} from '../src/utils/roleHierarchy.js';

interface MockFacultyRow {
  id: number;
  employee_id: string;
  name: string;
  email: string;
  password_hash: string;
  role_id: number;
  faculty_type_id: number;
  department: string;
  designation: string;
  approved: boolean;
  active: boolean;
  deleted: boolean;
  force_password_reset: boolean;
}

interface MockAuthTokenRow {
  faculty_id: number;
  revoked: boolean;
}

const TEST_JWT_SECRET = 'test-role-hierarchy-secret';

const ROLES_BY_ID: Record<number, string> = {
  1: 'SUPER_ADMIN',
  2: 'ADMIN',
  3: 'HOD',
  4: 'FACULTY'
};

const ROLE_IDS_BY_NAME: Record<string, number> = {
  SUPER_ADMIN: 1,
  ADMIN: 2,
  HOD: 3,
  FACULTY: 4
};

const signToken = (payload: { id: number; email: string; role: string; tokenVersion?: number }) => {
  return jwt.sign({ tokenVersion: 1, ...payload }, TEST_JWT_SECRET, { expiresIn: '1h' });
};

describe('roleHierarchy pure helper unit tests', () => {
  test('enforces strict role rank ordering FACULTY < HOD < ADMIN < SUPER_ADMIN', () => {
    assert.ok(ROLE_RANK.FACULTY < ROLE_RANK.HOD);
    assert.ok(ROLE_RANK.HOD < ROLE_RANK.ADMIN);
    assert.ok(ROLE_RANK.ADMIN < ROLE_RANK.SUPER_ADMIN);
    assert.equal(getRoleRank('unknown'), 0);
  });

  test('canAssignRole allows ADMIN to assign FACULTY/HOD only and SUPER_ADMIN to assign any role', () => {
    assert.equal(canAssignRole('ADMIN', 'FACULTY'), true);
    assert.equal(canAssignRole('ADMIN', 'HOD'), true);
    assert.equal(canAssignRole('ADMIN', 'ADMIN'), false);
    assert.equal(canAssignRole('ADMIN', 'SUPER_ADMIN'), false);
    assert.equal(canAssignRole('ADMIN', 'super_admin'), false);

    assert.equal(canAssignRole('SUPER_ADMIN', 'FACULTY'), true);
    assert.equal(canAssignRole('SUPER_ADMIN', 'HOD'), true);
    assert.equal(canAssignRole('SUPER_ADMIN', 'ADMIN'), true);
    assert.equal(canAssignRole('SUPER_ADMIN', 'SUPER_ADMIN'), true);

    assert.equal(canAssignRole('FACULTY', 'FACULTY'), false);
    assert.equal(canAssignRole('HOD', 'HOD'), false);
    assert.equal(canAssignRole('ADMIN', 'INVALID_ROLE'), false);
  });

  test('canManageTargetRole protects ADMIN and SUPER_ADMIN from non-SUPER_ADMIN callers', () => {
    assert.equal(canManageTargetRole('ADMIN', 'FACULTY'), true);
    assert.equal(canManageTargetRole('ADMIN', 'HOD'), true);
    assert.equal(canManageTargetRole('ADMIN', 'ADMIN'), false);
    assert.equal(canManageTargetRole('ADMIN', 'SUPER_ADMIN'), false);

    assert.equal(canManageTargetRole('SUPER_ADMIN', 'FACULTY'), true);
    assert.equal(canManageTargetRole('SUPER_ADMIN', 'HOD'), true);
    assert.equal(canManageTargetRole('SUPER_ADMIN', 'ADMIN'), true);
    assert.equal(canManageTargetRole('SUPER_ADMIN', 'SUPER_ADMIN'), true);
  });

  test('isSameUser normalizes numeric and string IDs safely', () => {
    assert.equal(isSameUser(2, '2'), true);
    assert.equal(isSameUser('10', 10), true);
    assert.equal(isSameUser(1, 2), false);
    assert.equal(isSameUser(undefined, 2), false);
  });
});

describe('Admin user & faculty role-hierarchy HTTP integration tests', () => {
  const originalExecute = pool.execute.bind(pool);
  const originalGetConnection = pool.getConnection.bind(pool);
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalConsoleLog = console.log;

  let server: http.Server;
  let baseUrl: string;
  let facultyTable: Map<number, MockFacultyRow>;
  let authTokens: Map<number, MockAuthTokenRow>;
  let nextInsertId: number;
  let txStats: { commits: number; rollbacks: number; writes: number };

  const seedDefaultUsers = () => {
    facultyTable = new Map<number, MockFacultyRow>([
      [1, {
        id: 1, employee_id: 'SA001', name: 'Root Super Admin', email: 'superadmin@nit.edu',
        password_hash: 'hash_sa', role_id: 1, faculty_type_id: 1, department: 'Administration',
        designation: 'Director', approved: true, active: true, deleted: false, force_password_reset: false
      }],
      [2, {
        id: 2, employee_id: 'AD001', name: 'Regular Admin', email: 'admin@nit.edu',
        password_hash: 'hash_ad', role_id: 2, faculty_type_id: 1, department: 'Administration',
        designation: 'Admin Officer', approved: true, active: true, deleted: false, force_password_reset: false
      }],
      [3, {
        id: 3, employee_id: 'AD002', name: 'Peer Admin', email: 'admin2@nit.edu',
        password_hash: 'hash_ad2', role_id: 2, faculty_type_id: 1, department: 'Administration',
        designation: 'Admin Officer', approved: true, active: true, deleted: false, force_password_reset: false
      }],
      [4, {
        id: 4, employee_id: 'HD001', name: 'CSE HOD', email: 'hod@nit.edu',
        password_hash: 'hash_hod', role_id: 3, faculty_type_id: 1, department: 'CSE',
        designation: 'Professor', approved: true, active: true, deleted: false, force_password_reset: false
      }],
      [5, {
        id: 5, employee_id: 'FC001', name: 'Approved Faculty', email: 'faculty@nit.edu',
        password_hash: 'hash_fac', role_id: 4, faculty_type_id: 1, department: 'CSE',
        designation: 'Assistant Professor', approved: true, active: true, deleted: false, force_password_reset: false
      }],
      [6, {
        id: 6, employee_id: 'FC002', name: 'Pending Faculty', email: 'pending@nit.edu',
        password_hash: 'hash_pend', role_id: 4, faculty_type_id: 1, department: 'ECE',
        designation: 'Assistant Professor', approved: false, active: true, deleted: false, force_password_reset: false
      }],
      [7, {
        id: 7, employee_id: 'SA002', name: 'Deleted Super Admin', email: 'deleted_sa@nit.edu',
        password_hash: 'hash_dsa', role_id: 1, faculty_type_id: 1, department: 'Administration',
        designation: 'Director', approved: true, active: true, deleted: true, force_password_reset: false
      }],
      [8, {
        id: 8, employee_id: 'FC003', name: 'Deleted Faculty', email: 'deleted_fac@nit.edu',
        password_hash: 'hash_dfac', role_id: 4, faculty_type_id: 1, department: 'CSE',
        designation: 'Assistant Professor', approved: true, active: true, deleted: true, force_password_reset: false
      }]
    ]);

    authTokens = new Map<number, MockAuthTokenRow>();
    for (const id of facultyTable.keys()) {
      authTokens.set(id, { faculty_id: id, revoked: false });
    }
    nextInsertId = 100;
    txStats = { commits: 0, rollbacks: 0, writes: 0 };
  };

  const installStatefulDbStub = () => {
    (pool as any).execute = async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM faculty f') && sql.includes('JOIN roles r ON f.role_id = r.id') && sql.includes('WHERE f.id = ?')) {
        const row = facultyTable.get(Number(params[0]));
        if (!row) return [[], []];
        return [[{
          id: row.id,
          active: row.active ? 1 : 0,
          deleted: row.deleted ? 1 : 0,
          approved: row.approved ? 1 : 0,
          role: ROLES_BY_ID[row.role_id]
        }], []];
      }
      return [[], []];
    };

    (pool as any).getConnection = async () => {
      let stagedFaculty = new Map<number, MockFacultyRow>();
      let stagedTokens = new Map<number, MockAuthTokenRow>();
      let inTx = false;

      const cloneState = () => {
        stagedFaculty = new Map(Array.from(facultyTable.entries()).map(([k, v]) => [k, { ...v }]));
        stagedTokens = new Map(Array.from(authTokens.entries()).map(([k, v]) => [k, { ...v }]));
      };

      return {
        beginTransaction: async () => {
          inTx = true;
          cloneState();
        },
        commit: async () => {
          if (inTx) {
            facultyTable = stagedFaculty;
            authTokens = stagedTokens;
            inTx = false;
            txStats.commits++;
          }
        },
        rollback: async () => {
          if (inTx) {
            inTx = false;
            txStats.rollbacks++;
          }
        },
        release: () => {},
        execute: async (sql: string, params: any[] = []) => {
          const db = inTx ? stagedFaculty : facultyTable;
          const tokens = inTx ? stagedTokens : authTokens;

          // Live caller role lookup
          if (sql.includes('SELECT r.name as role_name') && sql.includes('WHERE f.id = ? AND f.active = TRUE')) {
            const row = db.get(Number(params[0]));
            if (!row || !row.active || row.deleted || !row.approved) return [[], []];
            return [[{ role_name: ROLES_BY_ID[row.role_id] }], []];
          }

          // Target user with role lookup
          if (sql.includes('r.name as role_name') && sql.includes('FROM faculty f')) {
            const row = db.get(Number(params[0]));
            if (!row) return [[], []];
            return [[{
              ...row,
              approved: row.approved ? 1 : 0,
              active: row.active ? 1 : 0,
              deleted: row.deleted ? 1 : 0,
              role_name: ROLES_BY_ID[row.role_id]
            }], []];
          }

          // Roles table lookup
          if (sql.includes('FROM roles WHERE name = ?')) {
            const roleName = String(params[0] || '').toUpperCase();
            const id = ROLE_IDS_BY_NAME[roleName];
            return [id ? [{ id, name: roleName }] : [], []];
          }

          // Permanent delete select
          if (sql.includes('SELECT name, email FROM faculty WHERE id = ?')) {
            const row = db.get(Number(params[0]));
            return [row ? [{ name: row.name, email: row.email }] : [], []];
          }

          // INSERT faculty
          if (sql.includes('INSERT INTO faculty')) {
            txStats.writes++;
            const id = nextInsertId++;
            db.set(id, {
              id,
              employee_id: params[0],
              name: params[1],
              email: params[2],
              password_hash: params[3],
              role_id: Number(params[4]),
              faculty_type_id: Number(params[5]),
              department: params[6],
              designation: params[7],
              approved: true,
              active: true,
              deleted: false,
              force_password_reset: false
            });
            tokens.set(id, { faculty_id: id, revoked: false });
            return [{ insertId: id }, []];
          }

          // UPDATE faculty (updateUser)
          if (
            sql.includes('UPDATE faculty SET department = ?, designation = ?, faculty_type_id = ?, role_id = ? WHERE id = ?') ||
            sql.includes('UPDATE faculty SET department = ?, designation = ?, faculty_type_id = ?, role_id = ?, token_version = token_version + 1 WHERE id = ?')
          ) {
            txStats.writes++;
            const row = db.get(Number(params[4]));
            if (row) {
              row.department = params[0];
              row.designation = params[1];
              row.faculty_type_id = Number(params[2]);
              row.role_id = Number(params[3]);
            }
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          // UPDATE faculty (promoteUser)
          if (
            sql.includes('UPDATE faculty SET role_id = ? WHERE id = ?') ||
            sql.includes('UPDATE faculty SET role_id = ?, token_version = token_version + 1 WHERE id = ?')
          ) {
            txStats.writes++;
            const row = db.get(Number(params[1]));
            if (row) row.role_id = Number(params[0]);
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          // UPDATE faculty (approveFaculty)
          if (sql.includes('UPDATE faculty SET approved = TRUE, role_id = ? WHERE id = ?')) {
            txStats.writes++;
            const row = db.get(Number(params[1]));
            if (row) {
              row.approved = true;
              row.role_id = Number(params[0]);
            }
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          // UPDATE faculty (rejectFaculty)
          if (sql.includes('UPDATE faculty SET active = FALSE WHERE id = ?')) {
            txStats.writes++;
            const row = db.get(Number(params[0]));
            if (row) row.active = false;
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          // UPDATE faculty (updateCredentials)
          if (
            sql.includes('UPDATE faculty SET password_hash = ?, force_password_reset = ? WHERE id = ?') ||
            sql.includes('UPDATE faculty SET password_hash = ?, force_password_reset = ?, token_version = token_version + 1 WHERE id = ?')
          ) {
            txStats.writes++;
            const row = db.get(Number(params[2]));
            if (row) {
              row.password_hash = params[0];
              row.force_password_reset = Boolean(params[1]);
            }
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          if (
            sql.includes('UPDATE faculty SET force_password_reset = TRUE WHERE id = ?') ||
            sql.includes('UPDATE faculty SET force_password_reset = TRUE, token_version = token_version + 1 WHERE id = ?')
          ) {
            txStats.writes++;
            const row = db.get(Number(params[0]));
            if (row) row.force_password_reset = true;
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          if (sql.includes('UPDATE faculty SET token_version = token_version + 1 WHERE id = ?')) {
            txStats.writes++;
            const row = db.get(Number(params[0]));
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          // UPDATE faculty (deleteUser / bulkDelete)
          if (sql.includes('UPDATE faculty SET deleted = TRUE, deleted_at = NOW() WHERE id = ?')) {
            txStats.writes++;
            const row = db.get(Number(params[0]));
            if (row) row.deleted = true;
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          // UPDATE faculty (restoreUser)
          if (sql.includes('UPDATE faculty SET deleted = FALSE, deleted_at = NULL WHERE id = ?')) {
            txStats.writes++;
            const row = db.get(Number(params[0]));
            if (row) row.deleted = false;
            return [{ affectedRows: row ? 1 : 0 }, []];
          }

          // UPDATE auth_tokens
          if (sql.includes('UPDATE auth_tokens SET revoked = TRUE')) {
            txStats.writes++;
            const tokenRow = tokens.get(Number(params[0]));
            if (tokenRow) tokenRow.revoked = true;
            return [{ affectedRows: tokenRow ? 1 : 0 }, []];
          }

          // Stored procedures & admin_logs
          if (sql.includes('CALL sp_permanent_delete_user')) {
            txStats.writes++;
            db.delete(Number(params[0]));
            tokens.delete(Number(params[0]));
            return [[], []];
          }
          if (sql.includes('CALL sp_assign_default_leaves') || sql.includes('INSERT INTO admin_logs')) {
            return [[], []];
          }

          return [[], []];
        }
      };
    };
  };

  const requestJson = async (
    method: string,
    path: string,
    token: string,
    body?: Record<string, any>
  ): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Connection: 'close'
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const parsed = await res.json().catch(() => null);
    return { status: res.status, body: parsed };
  };

  before(async () => {
    console.log = () => {};
    const app = express();
    app.use(express.json());
    app.use('/api', routes);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}/api`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    clearAuthStatusCache();
    seedDefaultUsers();
    installStatefulDbStub();
  });

  afterEach(() => {
    (pool as any).execute = originalExecute;
    (pool as any).getConnection = originalGetConnection;
    clearAuthStatusCache();

    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  after(async () => {
    console.log = originalConsoleLog;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  });

  test('blocks all privilege escalation and SUPER_ADMIN/ADMIN mutation requests from an ADMIN token with HTTP 403', async () => {
    const adminToken = signToken({ id: 2, email: 'admin@nit.edu', role: 'ADMIN' });

    // 1. Self-promotion to SUPER_ADMIN
    const r1 = await requestJson('POST', '/admin/users/2/promote', adminToken, { role: 'SUPER_ADMIN' });
    assert.equal(r1.status, 403);
    assert.equal(facultyTable.get(2)!.role_id, 2);

    // 2. Promote faculty to SUPER_ADMIN or ADMIN
    const r2a = await requestJson('POST', '/admin/users/5/promote', adminToken, { role: 'SUPER_ADMIN' });
    assert.equal(r2a.status, 403);
    const r2b = await requestJson('POST', '/admin/users/5/promote', adminToken, { role: 'ADMIN' });
    assert.equal(r2b.status, 403);
    assert.equal(facultyTable.get(5)!.role_id, 4);

    // 3. Create user with SUPER_ADMIN or ADMIN role
    const r3a = await requestJson('POST', '/admin/users', adminToken, {
      employee_id: 'NEWSA', name: 'Evil SA', email: 'evilsa@nit.edu', password: 'Password123!',
      department: 'CSE', designation: 'Professor', joining_date: '2026-01-01', faculty_type_id: 1, role: 'SUPER_ADMIN'
    });
    assert.equal(r3a.status, 403);
    const r3b = await requestJson('POST', '/admin/users', adminToken, {
      employee_id: 'NEWAD', name: 'Evil Admin', email: 'evilad@nit.edu', password: 'Password123!',
      department: 'CSE', designation: 'Professor', joining_date: '2026-01-01', faculty_type_id: 1, role: 'ADMIN'
    });
    assert.equal(r3b.status, 403);

    // 4. updateUser assigning SUPER_ADMIN/ADMIN or targeting SUPER_ADMIN/ADMIN
    const r4a = await requestJson('PUT', '/admin/users/5', adminToken, { role: 'SUPER_ADMIN' });
    assert.equal(r4a.status, 403);
    const r4b = await requestJson('PUT', '/admin/users/5', adminToken, { role: 'ADMIN' });
    assert.equal(r4b.status, 403);
    const r4c = await requestJson('PUT', '/admin/users/1', adminToken, { department: 'Hacked' });
    assert.equal(r4c.status, 403);
    const r4d = await requestJson('PUT', '/admin/users/3', adminToken, { department: 'Hacked' });
    assert.equal(r4d.status, 403);
    assert.equal(facultyTable.get(1)!.department, 'Administration');

    // 5. approveFaculty with SUPER_ADMIN or ADMIN role
    const r5a = await requestJson('PUT', '/admin/faculty/6/approve', adminToken, { role: 'SUPER_ADMIN' });
    assert.equal(r5a.status, 403);
    const r5b = await requestJson('PUT', '/admin/faculty/6/approve', adminToken, { role: 'ADMIN' });
    assert.equal(r5b.status, 403);
    assert.equal(facultyTable.get(6)!.approved, false);

    // 6. updateCredentials targeting SUPER_ADMIN or peer ADMIN
    const r6a = await requestJson('PUT', '/admin/users/1/credentials', adminToken, {
      password: 'ResetPassword123!', forceReset: false, reason: 'test'
    });
    assert.equal(r6a.status, 403);
    const r6b = await requestJson('PUT', '/admin/users/3/credentials', adminToken, {
      password: 'ResetPassword123!', forceReset: false, reason: 'test'
    });
    assert.equal(r6b.status, 403);
    assert.equal(facultyTable.get(1)!.password_hash, 'hash_sa');
    assert.equal(authTokens.get(1)!.revoked, false);

    // 7. deleteUser targeting SUPER_ADMIN, peer ADMIN, or self
    const r7a = await requestJson('DELETE', '/admin/users/1', adminToken, { reason: 'test' });
    assert.equal(r7a.status, 403);
    const r7b = await requestJson('DELETE', '/admin/users/3', adminToken, { reason: 'test' });
    assert.equal(r7b.status, 403);
    const r7c = await requestJson('DELETE', '/admin/users/2', adminToken, { reason: 'self delete' });
    assert.equal(r7c.status, 403);
    assert.equal(facultyTable.get(1)!.deleted, false);
    assert.equal(authTokens.get(1)!.revoked, false);

    // 8. bulkDelete containing SUPER_ADMIN, peer ADMIN, or self — must reject with 403 and modify nothing
    const r8a = await requestJson('POST', '/admin/users/bulk-delete', adminToken, { ids: [5, 1], reason: 'test' });
    assert.equal(r8a.status, 403);
    const r8b = await requestJson('POST', '/admin/users/bulk-delete', adminToken, { ids: [5, 3], reason: 'test' });
    assert.equal(r8b.status, 403);
    const r8c = await requestJson('POST', '/admin/users/bulk-delete', adminToken, { ids: [5, 2], reason: 'test' });
    assert.equal(r8c.status, 403);
    assert.equal(facultyTable.get(5)!.deleted, false);
    assert.equal(facultyTable.get(1)!.deleted, false);
    assert.equal(authTokens.get(5)!.revoked, false);
    assert.equal(authTokens.get(1)!.revoked, false);

    // 9. restoreUser, forceLogout, rejectFaculty targeting SUPER_ADMIN or self
    const r9a = await requestJson('POST', '/admin/users/7/restore', adminToken);
    assert.equal(r9a.status, 403);
    assert.equal(facultyTable.get(7)!.deleted, true);

    const r9b = await requestJson('POST', '/admin/users/1/force-logout', adminToken);
    assert.equal(r9b.status, 403);
    assert.equal(authTokens.get(1)!.revoked, false);

    const r9c = await requestJson('PUT', '/admin/faculty/1/reject', adminToken, { reason: 'test' });
    assert.equal(r9c.status, 403);
    assert.equal(facultyTable.get(1)!.active, true);

    const r9d = await requestJson('PUT', '/admin/faculty/2/reject', adminToken, { reason: 'self' });
    assert.equal(r9d.status, 403);
    assert.equal(facultyTable.get(2)!.active, true);

    // 10. Permanent delete routes remain restricted to SUPER_ADMIN
    const r10a = await requestJson('DELETE', '/admin/users/5/permanent', adminToken, { reason: 'test' });
    assert.equal(r10a.status, 403);
    const r10b = await requestJson('POST', '/admin/users/bulk-permanent-delete', adminToken, { ids: [5], reason: 'test' });
    assert.equal(r10b.status, 403);

    // Zero writes should have been executed or committed across all rejected requests
    assert.equal(txStats.writes, 0);
    assert.equal(txStats.commits, 0);
    assert.ok(txStats.rollbacks >= 18);
  });

  test('restricts approveFaculty and rejectFaculty to unapproved accounts (approved = FALSE)', async () => {
    const adminToken = signToken({ id: 2, email: 'admin@nit.edu', role: 'ADMIN' });

    // Already approved faculty (id=5) -> 400
    const approveRes = await requestJson('PUT', '/admin/faculty/5/approve', adminToken, { role: 'HOD' });
    assert.equal(approveRes.status, 400);
    assert.equal(facultyTable.get(5)!.role_id, 4);

    const rejectRes = await requestJson('PUT', '/admin/faculty/5/reject', adminToken, { reason: 'No longer pending' });
    assert.equal(rejectRes.status, 400);
    assert.equal(facultyTable.get(5)!.active, true);

    // Unapproved faculty (id=6) -> 200
    const pendingApproveRes = await requestJson('PUT', '/admin/faculty/6/approve', adminToken, { role: 'HOD' });
    assert.equal(pendingApproveRes.status, 200);
    assert.equal(facultyTable.get(6)!.approved, true);
    assert.equal(facultyTable.get(6)!.role_id, 3);
  });

  test('allows ADMIN to manage FACULTY and HOD accounts normally', async () => {
    const adminToken = signToken({ id: 2, email: 'admin@nit.edu', role: 'ADMIN' });

    // Create FACULTY
    const createRes = await requestJson('POST', '/admin/users', adminToken, {
      employee_id: 'FC010', name: 'New Faculty', email: 'newfac@nit.edu', password: 'Password123!',
      department: 'CSE', designation: 'Assistant Professor', joining_date: '2026-01-01', faculty_type_id: 1, role: 'FACULTY'
    });
    assert.equal(createRes.status, 201);
    const createdId = createRes.body.id;

    // Promote FACULTY to HOD
    const promoteRes = await requestJson('POST', `/admin/users/${createdId}/promote`, adminToken, { role: 'HOD' });
    assert.equal(promoteRes.status, 200);
    assert.equal(facultyTable.get(createdId)!.role_id, 3);

    // Update HOD
    const updateRes = await requestJson('PUT', `/admin/users/${createdId}`, adminToken, {
      department: 'IT', designation: 'Associate Professor', faculty_type_id: 1, role: 'FACULTY'
    });
    assert.equal(updateRes.status, 200);
    assert.equal(facultyTable.get(createdId)!.role_id, 4);

    // Reset credentials & force logout
    const credRes = await requestJson('PUT', `/admin/users/${createdId}/credentials`, adminToken, {
      password: 'NewPassword123!', forceReset: true, reason: 'Reset'
    });
    assert.equal(credRes.status, 200);
    assert.equal(authTokens.get(createdId)!.revoked, true);

    const logoutRes = await requestJson('POST', `/admin/users/${createdId}/force-logout`, adminToken);
    assert.equal(logoutRes.status, 200);

    // Soft-delete & restore
    const delRes = await requestJson('DELETE', `/admin/users/${createdId}`, adminToken, { reason: 'Cleanup' });
    assert.equal(delRes.status, 200);
    assert.equal(facultyTable.get(createdId)!.deleted, true);

    const restoreRes = await requestJson('POST', `/admin/users/${createdId}/restore`, adminToken);
    assert.equal(restoreRes.status, 200);
    assert.equal(facultyTable.get(createdId)!.deleted, false);

    // Bulk delete FACULTY + HOD
    const bulkRes = await requestJson('POST', '/admin/users/bulk-delete', adminToken, {
      ids: [createdId, 4], reason: 'Batch'
    });
    assert.equal(bulkRes.status, 200);
    assert.equal(bulkRes.body.succeeded, 2);
    assert.equal(facultyTable.get(createdId)!.deleted, true);
    assert.equal(facultyTable.get(4)!.deleted, true);
  });

  test('allows SUPER_ADMIN full user management while still blocking self-demotion and self-deletion', async () => {
    const superAdminToken = signToken({ id: 1, email: 'superadmin@nit.edu', role: 'SUPER_ADMIN' });

    // Self-demotion blocked in promoteUser and updateUser
    const selfPromote = await requestJson('POST', '/admin/users/1/promote', superAdminToken, { role: 'ADMIN' });
    assert.equal(selfPromote.status, 403);
    const selfUpdateRole = await requestJson('PUT', '/admin/users/1', superAdminToken, { role: 'ADMIN' });
    assert.equal(selfUpdateRole.status, 403);

    // Self-deletion blocked in deleteUser, bulkDelete, permanentDelete, bulkPermanentDelete
    const selfDelete = await requestJson('DELETE', '/admin/users/1', superAdminToken, { reason: 'oops' });
    assert.equal(selfDelete.status, 403);
    const selfBulkDelete = await requestJson('POST', '/admin/users/bulk-delete', superAdminToken, { ids: [1, 5] });
    assert.equal(selfBulkDelete.status, 403);
    const selfPermDelete = await requestJson('DELETE', '/admin/users/1/permanent', superAdminToken, { reason: 'oops' });
    assert.equal(selfPermDelete.status, 403);
    assert.equal(facultyTable.get(1)!.deleted, false);
    assert.equal(facultyTable.get(1)!.role_id, 1);

    // SUPER_ADMIN can create ADMIN, promote to ADMIN/SUPER_ADMIN, reset ADMIN credentials, and delete ADMIN
    const createAdmin = await requestJson('POST', '/admin/users', superAdminToken, {
      employee_id: 'AD099', name: 'New Admin', email: 'newadmin@nit.edu', password: 'Password123!',
      department: 'Administration', designation: 'Admin', joining_date: '2026-01-01', faculty_type_id: 1, role: 'ADMIN'
    });
    assert.equal(createAdmin.status, 201);

    const promoteToAdmin = await requestJson('POST', '/admin/users/5/promote', superAdminToken, { role: 'ADMIN' });
    assert.equal(promoteToAdmin.status, 200);
    assert.equal(facultyTable.get(5)!.role_id, 2);

    const resetAdminCreds = await requestJson('PUT', '/admin/users/2/credentials', superAdminToken, {
      password: 'NewAdminPassword123!', forceReset: true, reason: 'Rotation'
    });
    assert.equal(resetAdminCreds.status, 200);

    const deleteAdmin = await requestJson('DELETE', '/admin/users/3', superAdminToken, { reason: 'Offboarded' });
    assert.equal(deleteAdmin.status, 200);
    assert.equal(facultyTable.get(3)!.deleted, true);

    const restoreSuperAdmin = await requestJson('POST', '/admin/users/7/restore', superAdminToken);
    assert.equal(restoreSuperAdmin.status, 200);
    assert.equal(facultyTable.get(7)!.deleted, false);
  });

  test('enforces live DB role rather than trusting a stale JWT role claim after demotion', async () => {
    // Issue a token claiming SUPER_ADMIN for user 2, whose live DB role is ADMIN
    const staleSuperAdminToken = signToken({ id: 2, email: 'admin@nit.edu', role: 'SUPER_ADMIN' });

    // Attempting to promote faculty to SUPER_ADMIN must be rejected with 403 based on live DB role (ADMIN)
    const r1 = await requestJson('POST', '/admin/users/5/promote', staleSuperAdminToken, { role: 'SUPER_ADMIN' });
    assert.equal(r1.status, 403);

    // Attempting permanent delete must also be rejected with 403 because authenticate loads live role (ADMIN)
    const r2 = await requestJson('DELETE', '/admin/users/5/permanent', staleSuperAdminToken, { reason: 'stale token' });
    assert.equal(r2.status, 403);

    // Now demote user 2 in DB to FACULTY and clear cache -> token claiming ADMIN must be rejected with 403
    facultyTable.get(2)!.role_id = 4;
    clearAuthStatusCache();
    const staleAdminToken = signToken({ id: 2, email: 'admin@nit.edu', role: 'ADMIN' });
    const r3 = await requestJson('POST', '/admin/users/5/promote', staleAdminToken, { role: 'HOD' });
    assert.equal(r3.status, 403);
  });
});

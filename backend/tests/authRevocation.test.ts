import test, { describe, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/database.js';
import routes from '../src/routes/index.js';
import { clearAuthStatusCache } from '../src/middleware/auth.js';

interface MockFacultyRecord {
  id: number;
  employee_id: string;
  name: string;
  email: string;
  password_hash: string;
  role_id: number;
  faculty_type_id: number;
  department: string;
  designation: string;
  approved: number;
  active: number;
  deleted: number;
  force_password_reset: number;
  token_version: number;
}

const ROLES: Record<number, string> = {
  1: 'SUPER_ADMIN',
  2: 'ADMIN',
  3: 'HOD',
  4: 'FACULTY'
};

const ROLE_NAME_TO_ID: Record<string, number> = {
  SUPER_ADMIN: 1,
  ADMIN: 2,
  HOD: 3,
  FACULTY: 4
};

const TEST_JWT_SECRET = 'integration-test-jwt-secret';
const TEST_REFRESH_SECRET = 'integration-test-refresh-secret';

describe('Express auth integration: live database roles & immediate token revocation', () => {
  const originalExecute = pool.execute.bind(pool);
  const originalGetConnection = pool.getConnection.bind(pool);
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalRefreshSecret = process.env.JWT_REFRESH_SECRET;

  let server: http.Server;
  let baseUrl: string;
  let facultyTable: Map<number, MockFacultyRecord>;
  let authTokensTable: Array<{ faculty_id: number; refresh_token: string; revoked: boolean }>;

  const runSql = async (sql: string, params: any[] = []): Promise<[any, any]> => {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    // Login query
    if (normalized.startsWith('SELECT f.*, r.name as role_name FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.email = ?')) {
      const email = String(params[0]);
      const match = Array.from(facultyTable.values()).find(
        (u) => u.email === email && u.active === 1 && u.deleted === 0
      );
      if (!match) return [[], []];
      return [[{ ...match, role_name: ROLES[match.role_id] }], []];
    }

    // Auth middleware live role + token_version lookup
    if (normalized.includes('SELECT f.id, f.email, f.active, f.deleted, f.approved, f.token_version, r.name AS role_name FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.id = ?')) {
      const id = Number(params[0]);
      const row = facultyTable.get(id);
      if (!row) return [[], []];
      return [
        [
          {
            id: row.id,
            email: row.email,
            active: row.active,
            deleted: row.deleted,
            approved: row.approved,
            token_version: row.token_version,
            role_name: ROLES[row.role_id]
          }
        ],
        []
      ];
    }

    // getProfile query
    if (normalized.startsWith('SELECT f.*, r.name as role_name, ft.name as faculty_type FROM faculty f')) {
      const id = Number(params[0]);
      const row = facultyTable.get(id);
      if (!row || row.active !== 1 || row.deleted !== 0) return [[], []];
      return [[{ ...row, role_name: ROLES[row.role_id], faculty_type: 'Assistant Professor' }], []];
    }

    // getAllUsers count & list queries
    if (normalized.startsWith('SELECT COUNT(*) as total FROM faculty f JOIN roles r ON f.role_id = r.id')) {
      const activeUsers = Array.from(facultyTable.values()).filter((u) => u.deleted === 0 && u.active === 1);
      return [[{ total: activeUsers.length }], []];
    }
    if (normalized.includes('r.name as role_name, ft.name as faculty_type_name') && normalized.includes('FROM faculty f')) {
      const activeUsers = Array.from(facultyTable.values())
        .filter((u) => u.deleted === 0 && u.active === 1)
        .map((u) => ({
          ...u,
          role_name: ROLES[u.role_id],
          faculty_type_name: 'Assistant Professor',
          pending_leave_count: 0,
          pending_product_count: 0
        }));
      return [activeUsers, []];
    }

    // Live caller role lookup (roleHierarchy.getCallerLiveRole)
    if (normalized.startsWith('SELECT r.name as role_name FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.id = ? AND f.active = TRUE')) {
      const row = facultyTable.get(Number(params[0]));
      if (!row || row.active !== 1 || row.deleted !== 0 || row.approved !== 1) return [[], []];
      return [[{ role_name: ROLES[row.role_id] }], []];
    }

    // Target user lookup with role (roleHierarchy.getTargetUserWithRole)
    if (normalized.startsWith('SELECT f.id, f.role_id, f.faculty_type_id, f.approved, f.active, f.deleted, f.email, f.name, f.department, f.designation, r.name as role_name FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.id = ?')) {
      const row = facultyTable.get(Number(params[0]));
      if (!row) return [[], []];
      return [[{ ...row, role_name: ROLES[row.role_id] }], []];
    }

    // Role lookup
    if (normalized === 'SELECT id FROM roles WHERE name = ?' || normalized === 'SELECT id, name FROM roles WHERE name = ?') {
      const roleName = String(params[0]).toUpperCase();
      const roleId = ROLE_NAME_TO_ID[roleName];
      return [roleId ? [{ id: roleId, name: roleName }] : [], []];
    }

    // Row locks for admin updates
    if (normalized === 'SELECT id, role_id, department, designation FROM faculty WHERE id = ? FOR UPDATE') {
      const row = facultyTable.get(Number(params[0]));
      return [row ? [{ ...row }] : [], []];
    }
    if (normalized === 'SELECT role_id FROM faculty WHERE id = ? FOR UPDATE') {
      const row = facultyTable.get(Number(params[0]));
      return [row ? [{ role_id: row.role_id }] : [], []];
    }
    if (normalized === 'SELECT email FROM faculty WHERE id = ? FOR UPDATE') {
      const row = facultyTable.get(Number(params[0]));
      return [row ? [{ email: row.email }] : [], []];
    }

    // Mutations
    if (normalized === 'UPDATE faculty SET role_id = ?, token_version = token_version + 1 WHERE id = ?') {
      const [roleId, id] = params;
      const row = facultyTable.get(Number(id));
      if (row) {
        row.role_id = Number(roleId);
        row.token_version += 1;
      }
      return [{ affectedRows: row ? 1 : 0 }, []];
    }
    if (normalized === 'UPDATE faculty SET department = ?, designation = ?, faculty_type_id = ?, role_id = ?, token_version = token_version + 1 WHERE id = ?') {
      const [department, designation, facultyTypeId, roleId, id] = params;
      const row = facultyTable.get(Number(id));
      if (row) {
        row.department = department;
        row.designation = designation;
        row.faculty_type_id = Number(facultyTypeId);
        row.role_id = Number(roleId);
        row.token_version += 1;
      }
      return [{ affectedRows: row ? 1 : 0 }, []];
    }
    if (normalized === 'UPDATE faculty SET department = ?, designation = ?, faculty_type_id = ?, role_id = ? WHERE id = ?') {
      const [department, designation, facultyTypeId, roleId, id] = params;
      const row = facultyTable.get(Number(id));
      if (row) {
        row.department = department;
        row.designation = designation;
        row.faculty_type_id = Number(facultyTypeId);
        row.role_id = Number(roleId);
      }
      return [{ affectedRows: row ? 1 : 0 }, []];
    }
    if (normalized === 'UPDATE faculty SET password_hash = ?, force_password_reset = ?, token_version = token_version + 1 WHERE id = ?') {
      const [passwordHash, forceReset, id] = params;
      const row = facultyTable.get(Number(id));
      if (row) {
        row.password_hash = passwordHash;
        row.force_password_reset = forceReset ? 1 : 0;
        row.token_version += 1;
      }
      return [{ affectedRows: row ? 1 : 0 }, []];
    }
    if (normalized === 'UPDATE faculty SET force_password_reset = TRUE, token_version = token_version + 1 WHERE id = ?') {
      const row = facultyTable.get(Number(params[0]));
      if (row) {
        row.force_password_reset = 1;
        row.token_version += 1;
      }
      return [{ affectedRows: row ? 1 : 0 }, []];
    }
    if (normalized === 'UPDATE faculty SET token_version = token_version + 1 WHERE id = ?') {
      const row = facultyTable.get(Number(params[0]));
      if (row) {
        row.token_version += 1;
      }
      return [{ affectedRows: row ? 1 : 0 }, []];
    }
    if (normalized.startsWith('INSERT INTO auth_tokens')) {
      authTokensTable.push({
        faculty_id: Number(params[0]),
        refresh_token: String(params[1]),
        revoked: false
      });
      return [{ insertId: authTokensTable.length }, []];
    }
    if (normalized.startsWith('UPDATE auth_tokens SET revoked = TRUE')) {
      const facultyId = Number(params[0]);
      for (const t of authTokensTable) {
        if (t.faculty_id === facultyId) t.revoked = true;
      }
      return [{ affectedRows: 1 }, []];
    }
    if (normalized.startsWith('UPDATE faculty SET last_login = NOW()') || normalized.startsWith('INSERT INTO admin_logs')) {
      return [{ affectedRows: 1 }, []];
    }

    throw new Error(`Unexpected SQL in integration test: ${normalized}`);
  };

  const apiRequest = async (
    method: string,
    path: string,
    options?: { token?: string; body?: Record<string, any> }
  ) => {
    const headers: Record<string, string> = {};
    if (options?.token) headers.Authorization = `Bearer ${options.token}`;
    if (options?.body) headers['Content-Type'] = 'application/json';

    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: options?.body ? JSON.stringify(options.body) : undefined
    });
    const data = await response.json();
    return { status: response.status, data };
  };

  beforeEach(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.JWT_REFRESH_SECRET = TEST_REFRESH_SECRET;
    clearAuthStatusCache();

    const passwordHash = await bcrypt.hash('password123', 4);
    facultyTable = new Map<number, MockFacultyRecord>([
      [
        1,
        {
          id: 1,
          employee_id: 'EMP001',
          name: 'Super Admin',
          email: 'superadmin@nit.edu',
          password_hash: passwordHash,
          role_id: 1,
          faculty_type_id: 1,
          department: 'Administration',
          designation: 'Dean',
          approved: 1,
          active: 1,
          deleted: 0,
          force_password_reset: 0,
          token_version: 1
        }
      ],
      [
        2,
        {
          id: 2,
          employee_id: 'EMP002',
          name: 'Demoted Admin',
          email: 'admin2@nit.edu',
          password_hash: passwordHash,
          role_id: 2,
          faculty_type_id: 1,
          department: 'CSE',
          designation: 'Professor',
          approved: 1,
          active: 1,
          deleted: 0,
          force_password_reset: 0,
          token_version: 1
        }
      ],
      [
        3,
        {
          id: 3,
          employee_id: 'EMP003',
          name: 'Regular Faculty',
          email: 'faculty3@nit.edu',
          password_hash: passwordHash,
          role_id: 4,
          faculty_type_id: 1,
          department: 'CSE',
          designation: 'Assistant Professor',
          approved: 1,
          active: 1,
          deleted: 0,
          force_password_reset: 0,
          token_version: 1
        }
      ]
    ]);
    authTokensTable = [];

    (pool as any).execute = runSql;
    (pool as any).getConnection = async () => ({
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
      execute: runSql
    });

    const app = express();
    app.use(express.json());
    app.use('/api', routes);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') {
          baseUrl = `http://127.0.0.1:${address.port}`;
        }
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    (pool as any).execute = originalExecute;
    (pool as any).getConnection = originalGetConnection;
    clearAuthStatusCache();

    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;

    if (originalRefreshSecret === undefined) delete process.env.JWT_REFRESH_SECRET;
    else process.env.JWT_REFRESH_SECRET = originalRefreshSecret;
  });

  after(async () => {
    await pool.end();
  });

  test('demoting an ADMIN via promoteUser immediately blocks pre-demotion JWT from admin routes', async () => {
    // 1. Log in SUPER_ADMIN (user 1) and ADMIN (user 2)
    const superLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'superadmin@nit.edu', password: 'password123' }
    });
    assert.equal(superLogin.status, 200);

    const adminLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'admin2@nit.edu', password: 'password123' }
    });
    assert.equal(adminLogin.status, 200);
    const oldAdminToken = adminLogin.data.accessToken;

    // Verify tokenVersion claim is minted
    const decoded = jwt.verify(oldAdminToken, TEST_JWT_SECRET) as any;
    assert.equal(decoded.tokenVersion, 1);

    // 2. Pre-demotion: ADMIN can access GET /api/admin/users
    const beforeDemotion = await apiRequest('GET', '/api/admin/users', { token: oldAdminToken });
    assert.equal(beforeDemotion.status, 200);

    // 3. SUPER_ADMIN demotes user 2 to FACULTY via POST /api/admin/users/2/promote
    const demoteRes = await apiRequest('POST', '/api/admin/users/2/promote', {
      token: superLogin.data.accessToken,
      body: { role: 'FACULTY' }
    });
    assert.equal(demoteRes.status, 200);
    assert.equal(facultyTable.get(2)?.token_version, 2);

    // 4. Pre-demotion JWT is immediately rejected on GET /api/admin/users
    const afterDemotion = await apiRequest('GET', '/api/admin/users', { token: oldAdminToken });
    assert.equal(afterDemotion.status, 401);

    // 5. Re-logging in issues a fresh token with FACULTY role, which receives 403 on admin routes
    const reLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'admin2@nit.edu', password: 'password123' }
    });
    assert.equal(reLogin.status, 200);
    assert.equal(reLogin.data.user.role, 'FACULTY');
    const freshFacultyRes = await apiRequest('GET', '/api/admin/users', {
      token: reLogin.data.accessToken
    });
    assert.equal(freshFacultyRes.status, 403);
  });

  test('updateUser increments token_version only when role_id changes', async () => {
    const superLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'superadmin@nit.edu', password: 'password123' }
    });
    const adminLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'admin2@nit.edu', password: 'password123' }
    });
    const adminToken = adminLogin.data.accessToken;

    // Non-role update preserves token_version and active session
    const nonRoleUpdate = await apiRequest('PUT', '/api/admin/users/2', {
      token: superLogin.data.accessToken,
      body: { department: 'ECE', designation: 'Senior Professor', faculty_type_id: 1, role: 'ADMIN' }
    });
    assert.equal(nonRoleUpdate.status, 200);
    assert.equal(facultyTable.get(2)?.token_version, 1);

    const stillValid = await apiRequest('GET', '/api/admin/users', { token: adminToken });
    assert.equal(stillValid.status, 200);

    // Role change via updateUser increments token_version and revokes old JWT
    const roleUpdate = await apiRequest('PUT', '/api/admin/users/2', {
      token: superLogin.data.accessToken,
      body: { department: 'ECE', designation: 'Senior Professor', faculty_type_id: 1, role: 'FACULTY' }
    });
    assert.equal(roleUpdate.status, 200);
    assert.equal(facultyTable.get(2)?.token_version, 2);

    const revokedRes = await apiRequest('GET', '/api/admin/users', { token: adminToken });
    assert.equal(revokedRes.status, 401);
  });

  test('authenticate uses live DB role_name even if JWT carries a stale ADMIN role claim', async () => {
    const adminLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'admin2@nit.edu', password: 'password123' }
    });
    const tokenWithAdminClaim = adminLogin.data.accessToken;

    // Simulate out-of-band DB role change without token_version bump (e.g., direct SQL)
    facultyTable.get(2)!.role_id = 4; // FACULTY
    clearAuthStatusCache();

    // Token version still matches (1 === 1), so authenticate succeeds but sets req.user.role = 'FACULTY'
    // -> authorize('ADMIN', 'SUPER_ADMIN') must reject with HTTP 403!
    const adminRouteRes = await apiRequest('GET', '/api/admin/users', { token: tokenWithAdminClaim });
    assert.equal(adminRouteRes.status, 403);

    // Non-admin route still works with live FACULTY role
    const profileRes = await apiRequest('GET', '/api/auth/profile', { token: tokenWithAdminClaim });
    assert.equal(profileRes.status, 200);
  });

  test('forceLogout and updateCredentials immediately revoke pre-revocation JWTs on all authenticated routes', async () => {
    const superLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'superadmin@nit.edu', password: 'password123' }
    });
    const facultyLogin = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'faculty3@nit.edu', password: 'password123' }
    });
    assert.equal(facultyLogin.status, 200);
    const tokenBeforeLogout = facultyLogin.data.accessToken;

    // Active before forceLogout
    const profileBefore = await apiRequest('GET', '/api/auth/profile', { token: tokenBeforeLogout });
    assert.equal(profileBefore.status, 200);

    // POST /api/admin/users/3/force-logout
    const logoutRes = await apiRequest('POST', '/api/admin/users/3/force-logout', {
      token: superLogin.data.accessToken
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(facultyTable.get(3)?.token_version, 2);

    // Pre-revocation JWT fails with HTTP 401
    const profileAfterLogout = await apiRequest('GET', '/api/auth/profile', { token: tokenBeforeLogout });
    assert.equal(profileAfterLogout.status, 401);

    // User logs in again -> gets tokenVersion 2 -> profile works
    const reloginAfterLogout = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'faculty3@nit.edu', password: 'password123' }
    });
    assert.equal(reloginAfterLogout.status, 200);
    const tokenBeforeReset = reloginAfterLogout.data.accessToken;
    assert.equal((jwt.verify(tokenBeforeReset, TEST_JWT_SECRET) as any).tokenVersion, 2);

    const profileRelogged = await apiRequest('GET', '/api/auth/profile', { token: tokenBeforeReset });
    assert.equal(profileRelogged.status, 200);

    // PUT /api/admin/users/3/credentials
    const credRes = await apiRequest('PUT', '/api/admin/users/3/credentials', {
      token: superLogin.data.accessToken,
      body: { password: 'newPassword456', forceReset: false, reason: 'Compromised account' }
    });
    assert.equal(credRes.status, 200);
    assert.equal(facultyTable.get(3)?.token_version, 3);

    // Pre-reset JWT fails with HTTP 401
    const profileAfterReset = await apiRequest('GET', '/api/auth/profile', { token: tokenBeforeReset });
    assert.equal(profileAfterReset.status, 401);

    // Logging in with new password succeeds with tokenVersion 3
    const reloginAfterReset = await apiRequest('POST', '/api/auth/login', {
      body: { email: 'faculty3@nit.edu', password: 'newPassword456' }
    });
    assert.equal(reloginAfterReset.status, 200);
    assert.equal((jwt.verify(reloginAfterReset.data.accessToken, TEST_JWT_SECRET) as any).tokenVersion, 3);

    const profileFinal = await apiRequest('GET', '/api/auth/profile', {
      token: reloginAfterReset.data.accessToken
    });
    assert.equal(profileFinal.status, 200);
  });

  test('rejects legacy JWTs that omit tokenVersion with HTTP 401', async () => {
    const legacyToken = jwt.sign(
      { id: 3, email: 'faculty3@nit.edu', role: 'FACULTY' },
      TEST_JWT_SECRET,
      { expiresIn: '1h' }
    );

    const res = await apiRequest('GET', '/api/auth/profile', { token: legacyToken });
    assert.equal(res.status, 401);
  });
});

import test, { describe, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import express from 'express';
import { AddressInfo } from 'node:net';
import { pool } from '../src/config/database.js';
import routes from '../src/routes/index.js';
import { login, changePassword } from '../src/controllers/authController.js';
import {
  authenticate,
  authenticatePasswordChange,
  authorize,
  clearAuthStatusCache,
  AuthRequest
} from '../src/middleware/auth.js';
import { bootstrapAdmin, parseBootstrapAdminEnv } from '../src/scripts/bootstrapAdmin.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const TEST_JWT_SECRET = 'test-admin-bootstrap-jwt-secret';
const TEST_JWT_REFRESH_SECRET = 'test-admin-bootstrap-refresh-secret';

interface MockFacultyRow {
  id: number;
  employee_id: string;
  name: string;
  email: string;
  password_hash: string;
  role_id: number;
  role_name: string;
  faculty_type_id: number;
  department: string;
  designation: string;
  approved: boolean;
  active: boolean;
  deleted: boolean;
  force_password_reset: boolean;
}

const createMockResponse = () => {
  let statusCode = 200;
  let body: any = undefined;
  const res: any = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => body
  };
  return res;
};

describe('Schema hygiene, admin bootstrap, and force_password_reset enforcement', () => {
  const originalExecute = pool.execute.bind(pool);
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalJwtRefreshSecret = process.env.JWT_REFRESH_SECRET;

  let facultyRows: MockFacultyRow[];
  let nextFacultyId: number;
  let authTokens: Array<{ faculty_id: number; refresh_token: string; revoked: boolean }>;

  const createInMemoryDb = () => ({
    execute: async (sql: string, params: any[] = []): Promise<[any, any]> => {
      if (sql.includes("SELECT id FROM roles WHERE name = 'SUPER_ADMIN'")) {
        return [[{ id: 1 }], []];
      }
      if (sql.includes('SELECT id FROM faculty_types WHERE active = TRUE')) {
        return [[{ id: 1 }], []];
      }
      if (sql.includes('SELECT id, email FROM faculty WHERE role_id = ? AND deleted = FALSE')) {
        const matches = facultyRows.filter((row) => row.role_id === params[0] && !row.deleted);
        return [matches.map((row) => ({ id: row.id, email: row.email })), []];
      }
      if (sql.includes('SELECT id FROM faculty WHERE email = ? OR employee_id = ?')) {
        const matches = facultyRows.filter(
          (row) => row.email === params[0] || row.employee_id === params[1]
        );
        return [matches.map((row) => ({ id: row.id })), []];
      }
      if (sql.includes('INSERT INTO faculty')) {
        const [
          employee_id,
          name,
          email,
          password_hash,
          role_id,
          faculty_type_id,
          department,
          designation,
          force_password_reset
        ] = params;
        facultyRows.push({
          id: nextFacultyId++,
          employee_id,
          name,
          email,
          password_hash,
          role_id,
          role_name: role_id === 1 ? 'SUPER_ADMIN' : 'FACULTY',
          faculty_type_id,
          department,
          designation,
          approved: true,
          active: true,
          deleted: false,
          force_password_reset: Boolean(force_password_reset)
        });
        return [{ insertId: nextFacultyId - 1 }, []];
      }
      if (sql.includes('SELECT f.*, r.name as role_name FROM faculty f')) {
        const email = params[0];
        const matches = facultyRows.filter(
          (row) => row.email === email && row.active && !row.deleted
        );
        return [matches, []];
      }
      if (
        sql.includes('SELECT id, active, deleted, approved FROM faculty WHERE id = ?') ||
        (sql.includes('FROM faculty f') && sql.includes('JOIN roles r ON f.role_id = r.id') && sql.includes('WHERE f.id = ?'))
      ) {
        const id = Number(params[0]);
        const match = facultyRows.find((row) => row.id === id);
        return [
          match
            ? [
                {
                  id: match.id,
                  email: match.email,
                  active: match.active ? 1 : 0,
                  deleted: match.deleted ? 1 : 0,
                  approved: match.approved ? 1 : 0,
                  role_name: match.role_name,
                  token_version: 1
                }
              ]
            : [],
          []
        ];
      }
      if (sql.includes('SELECT id, password_hash FROM faculty WHERE id = ?')) {
        const id = Number(params[0]);
        const match = facultyRows.find(
          (row) => row.id === id && row.active && !row.deleted && row.approved
        );
        return [match ? [{ id: match.id, password_hash: match.password_hash }] : [], []];
      }
      if (sql.includes('UPDATE faculty SET password_hash = ?, force_password_reset = FALSE WHERE id = ?')) {
        const [passwordHash, id] = params;
        const match = facultyRows.find((row) => row.id === Number(id));
        if (match) {
          match.password_hash = passwordHash;
          match.force_password_reset = false;
        }
        return [{ affectedRows: match ? 1 : 0 }, []];
      }
      if (sql.includes('INSERT INTO auth_tokens')) {
        authTokens.push({ faculty_id: Number(params[0]), refresh_token: params[1], revoked: false });
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('UPDATE auth_tokens SET revoked = TRUE')) {
        const facultyId = Number(params[0]);
        for (const token of authTokens) {
          if (token.faculty_id === facultyId) {
            token.revoked = true;
          }
        }
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('UPDATE faculty SET last_login = NOW() WHERE id = ?')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('SELECT COUNT(*) as total FROM faculty f')) {
        return [[{ total: facultyRows.length }], []];
      }
      if (sql.includes('FROM faculty f') && sql.includes('JOIN faculty_types ft')) {
        return [facultyRows, []];
      }
      return [[], []];
    }
  });

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.JWT_REFRESH_SECRET = TEST_JWT_REFRESH_SECRET;
    clearAuthStatusCache();
    facultyRows = [];
    nextFacultyId = 1;
    authTokens = [];

    const db = createInMemoryDb();
    (pool as any).execute = db.execute;
  });

  afterEach(() => {
    (pool as any).execute = originalExecute;
    clearAuthStatusCache();

    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;

    if (originalJwtRefreshSecret === undefined) delete process.env.JWT_REFRESH_SECRET;
    else process.env.JWT_REFRESH_SECRET = originalJwtRefreshSecret;
  });

  after(async () => {
    await pool.end();
  });

  test('database/schema.sql contains no hardcoded faculty accounts or bcrypt hashes, and seed.dev.sql is guarded', () => {
    const schemaSql = fs.readFileSync(path.join(REPO_ROOT, 'database', 'schema.sql'), 'utf8');
    assert.equal(
      /^INSERT\s+INTO\s+faculty\b/im.test(schemaSql),
      false,
      'schema.sql must not contain top-level INSERT INTO faculty statements'
    );
    assert.equal(schemaSql.includes('admin@university.edu'), false, 'schema.sql must not reference admin@university.edu');
    assert.equal(schemaSql.includes('john.doe@university.edu'), false, 'schema.sql must not reference john.doe@university.edu');
    assert.equal(schemaSql.includes('$2b$'), false, 'schema.sql must not contain hardcoded bcrypt hashes');

    const seedDevPath = path.join(REPO_ROOT, 'database', 'seed.dev.sql');
    assert.equal(fs.existsSync(seedDevPath), true, 'database/seed.dev.sql should exist for optional local dev fixtures');
    const seedDevSql = fs.readFileSync(seedDevPath, 'utf8');
    assert.match(seedDevSql, /LOCAL DEVELOPMENT/i);
    assert.match(seedDevSql, /DO NOT import this file in staging or production/i);
  });

  test('proof flow: fresh schema leaves faculty empty and rejects default admin@university.edu login with HTTP 401', async () => {
    const req: any = {
      body: {
        email: 'admin@university.edu',
        password: 'admin123'
      }
    };
    const res = createMockResponse();

    await login(req, res);

    assert.equal(res.getStatus(), 401);
    assert.equal(res.getBody().accessToken, undefined);
    assert.equal(res.getBody().error, 'Invalid credentials or account deactivated');
  });

  test('bootstrapAdmin fails closed when required env vars are missing or password is weak', async () => {
    assert.throws(
      () => parseBootstrapAdminEnv({}),
      /Missing required environment variable\(s\) for admin bootstrap/
    );

    assert.throws(
      () =>
        parseBootstrapAdminEnv({
          BOOTSTRAP_ADMIN_EMAIL: 'admin@university.edu',
          BOOTSTRAP_ADMIN_NAME: 'System Administrator',
          BOOTSTRAP_ADMIN_PASSWORD: 'admin123'
        }),
      /does not meet minimum strength requirements/
    );

    await assert.rejects(
      () =>
        bootstrapAdmin(
          {
            BOOTSTRAP_ADMIN_EMAIL: 'invalid-email',
            BOOTSTRAP_ADMIN_NAME: 'System Administrator',
            BOOTSTRAP_ADMIN_PASSWORD: 'Strong!Password123'
          },
          pool as any
        ),
      /valid email address/
    );
    assert.equal(facultyRows.length, 0);
  });

  test('bootstrapAdmin creates SUPER_ADMIN once with force_password_reset=TRUE and is idempotent on re-run', async () => {
    const env = {
      BOOTSTRAP_ADMIN_EMAIL: 'superadmin@university.edu',
      BOOTSTRAP_ADMIN_NAME: 'Initial Super Admin',
      BOOTSTRAP_ADMIN_PASSWORD: 'Temp!BootstrapPassword1'
    };

    const firstResult = await bootstrapAdmin(env, pool as any);
    assert.equal(firstResult.created, true);
    assert.equal(firstResult.email, 'superadmin@university.edu');
    assert.equal(firstResult.forcePasswordReset, true);
    assert.equal(facultyRows.length, 1);
    assert.equal(facultyRows[0].role_name, 'SUPER_ADMIN');
    assert.equal(facultyRows[0].force_password_reset, true);
    assert.equal(
      await bcrypt.compare('Temp!BootstrapPassword1', facultyRows[0].password_hash),
      true
    );

    const originalHash = facultyRows[0].password_hash;

    // Re-run with different credentials must refuse to overwrite existing SUPER_ADMIN
    const secondResult = await bootstrapAdmin(
      {
        BOOTSTRAP_ADMIN_EMAIL: 'attacker@university.edu',
        BOOTSTRAP_ADMIN_NAME: 'Overwrite Attempt',
        BOOTSTRAP_ADMIN_PASSWORD: 'Another!StrongPassword2'
      },
      pool as any
    );

    assert.equal(secondResult.created, false);
    assert.match(secondResult.reason || '', /already exists/i);
    assert.equal(facultyRows.length, 1);
    assert.equal(facultyRows[0].email, 'superadmin@university.edu');
    assert.equal(facultyRows[0].password_hash, originalHash);
  });

  test('force_password_reset blocks normal session & admin routes until password is changed via changePassword', async () => {
    await bootstrapAdmin(
      {
        BOOTSTRAP_ADMIN_EMAIL: 'superadmin@university.edu',
        BOOTSTRAP_ADMIN_NAME: 'Initial Super Admin',
        BOOTSTRAP_ADMIN_PASSWORD: 'Temp!BootstrapPassword1'
      },
      pool as any
    );

    // 1. Login with temporary bootstrap password -> 403 PASSWORD_RESET_REQUIRED with restricted token
    const firstLoginRes = createMockResponse();
    await login(
      {
        body: {
          email: 'superadmin@university.edu',
          password: 'Temp!BootstrapPassword1'
        }
      } as any,
      firstLoginRes
    );

    assert.equal(firstLoginRes.getStatus(), 403);
    assert.equal(firstLoginRes.getBody().code, 'PASSWORD_RESET_REQUIRED');
    assert.equal(firstLoginRes.getBody().forcePasswordReset, true);
    assert.equal(firstLoginRes.getBody().accessToken, undefined);
    assert.equal(firstLoginRes.getBody().refreshToken, undefined);
    assert.ok(firstLoginRes.getBody().passwordResetToken);

    const resetToken = firstLoginRes.getBody().passwordResetToken as string;

    // 2. Restricted passwordResetToken must be rejected by normal authenticate middleware
    const adminRouteReq = {
      headers: { authorization: `Bearer ${resetToken}` }
    } as AuthRequest;
    const adminRouteRes = createMockResponse();
    let adminRouteNextCalled = false;
    await authenticate(adminRouteReq, adminRouteRes, () => {
      adminRouteNextCalled = true;
    });

    assert.equal(adminRouteNextCalled, false);
    assert.equal(adminRouteRes.getStatus(), 403);
    assert.equal(adminRouteRes.getBody().code, 'PASSWORD_RESET_REQUIRED');

    // 3. Restricted passwordResetToken IS accepted by authenticatePasswordChange + changePassword
    const changeReq = {
      headers: { authorization: `Bearer ${resetToken}` },
      body: {
        currentPassword: 'Temp!BootstrapPassword1',
        newPassword: 'Rotated!SuperAdminPass2026'
      }
    } as AuthRequest;
    const changeRes = createMockResponse();
    let changeAuthPassed = false;
    await authenticatePasswordChange(changeReq, changeRes, () => {
      changeAuthPassed = true;
    });
    assert.equal(changeAuthPassed, true);

    await changePassword(changeReq, changeRes);
    assert.equal(changeRes.getStatus(), 200);
    assert.equal(facultyRows[0].force_password_reset, false);

    // 4. Login with rotated password now issues normal SUPER_ADMIN JWT
    const secondLoginRes = createMockResponse();
    await login(
      {
        body: {
          email: 'superadmin@university.edu',
          password: 'Rotated!SuperAdminPass2026'
        }
      } as any,
      secondLoginRes
    );

    assert.equal(secondLoginRes.getStatus(), 200);
    assert.equal(secondLoginRes.getBody().user.role, 'SUPER_ADMIN');
    assert.ok(secondLoginRes.getBody().accessToken);

    // 5. Normal accessToken passes authenticate + authorize('ADMIN', 'SUPER_ADMIN')
    const authorizedReq = {
      headers: { authorization: `Bearer ${secondLoginRes.getBody().accessToken}` }
    } as AuthRequest;
    const authorizedRes = createMockResponse();
    let authPassed = false;
    await authenticate(authorizedReq, authorizedRes, () => {
      authPassed = true;
    });
    assert.equal(authPassed, true);

    let roleAuthorized = false;
    authorize('ADMIN', 'SUPER_ADMIN')(authorizedReq, authorizedRes, () => {
      roleAuthorized = true;
    });
    assert.equal(roleAuthorized, true);
  });

  test('end-to-end HTTP proof flow via Express routes', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', routes);

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${port}/api`;

      // 1. Fresh schema: default admin@university.edu login must return HTTP 401
      const defaultLoginResp = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'admin@university.edu', password: 'admin123' })
      });
      assert.equal(defaultLoginResp.status, 401);

      // 2. Bootstrap initial SUPER_ADMIN
      const bootstrapRes = await bootstrapAdmin(
        {
          BOOTSTRAP_ADMIN_EMAIL: 'ops-admin@university.edu',
          BOOTSTRAP_ADMIN_NAME: 'Ops Admin',
          BOOTSTRAP_ADMIN_PASSWORD: 'Init!TempPassword1'
        },
        pool as any
      );
      assert.equal(bootstrapRes.created, true);

      // 3. First login returns HTTP 403 with restricted passwordResetToken
      const firstLoginResp = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ops-admin@university.edu', password: 'Init!TempPassword1' })
      });
      assert.equal(firstLoginResp.status, 403);
      const firstLoginBody: any = await firstLoginResp.json();
      assert.equal(firstLoginBody.code, 'PASSWORD_RESET_REQUIRED');
      assert.ok(firstLoginBody.passwordResetToken);

      // 4. Restricted token is rejected on GET /api/admin/faculty
      const blockedAdminResp = await fetch(`${baseUrl}/admin/faculty`, {
        headers: { authorization: `Bearer ${firstLoginBody.passwordResetToken}` }
      });
      assert.equal(blockedAdminResp.status, 403);

      // 5. Weak password rejected on POST /api/auth/change-password
      const weakChangeResp = await fetch(`${baseUrl}/auth/change-password`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${firstLoginBody.passwordResetToken}`
        },
        body: JSON.stringify({
          currentPassword: 'Init!TempPassword1',
          newPassword: 'short'
        })
      });
      assert.equal(weakChangeResp.status, 400);

      // 6. Wrong current password rejected on POST /api/auth/change-password
      const wrongCurrentResp = await fetch(`${baseUrl}/auth/change-password`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${firstLoginBody.passwordResetToken}`
        },
        body: JSON.stringify({
          currentPassword: 'Wrong!CurrentPassword1',
          newPassword: 'Rotated!StrongPassword2'
        })
      });
      assert.equal(wrongCurrentResp.status, 401);

      // 7. Valid password change succeeds
      const okChangeResp = await fetch(`${baseUrl}/auth/change-password`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${firstLoginBody.passwordResetToken}`
        },
        body: JSON.stringify({
          currentPassword: 'Init!TempPassword1',
          newPassword: 'Rotated!StrongPassword2'
        })
      });
      assert.equal(okChangeResp.status, 200);

      // 8. Login with rotated password returns HTTP 200 + SUPER_ADMIN JWT
      const finalLoginResp = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'ops-admin@university.edu',
          password: 'Rotated!StrongPassword2'
        })
      });
      assert.equal(finalLoginResp.status, 200);
      const finalLoginBody: any = await finalLoginResp.json();
      assert.equal(finalLoginBody.user.role, 'SUPER_ADMIN');
      assert.ok(finalLoginBody.accessToken);

      // 9. GET /api/admin/faculty now succeeds with HTTP 200
      const adminResp = await fetch(`${baseUrl}/admin/faculty`, {
        headers: { authorization: `Bearer ${finalLoginBody.accessToken}` }
      });
      assert.equal(adminResp.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

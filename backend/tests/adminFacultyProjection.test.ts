import test, { after, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { AddressInfo } from 'node:net';
import { pool } from '../src/config/database.js';
import routes from '../src/routes/index.js';
import { clearAuthStatusCache } from '../src/middleware/auth.js';
import { getAllFaculty, getPendingFaculty } from '../src/controllers/adminController.js';
import { getAllUsers, getUserById } from '../src/controllers/adminUserController.js';
import { SAFE_FACULTY_COLUMN_NAMES, SAFE_FACULTY_COLUMNS } from '../src/utils/facultyColumns.js';

const originalExecute = pool.execute.bind(pool);
const originalJwtSecret = process.env.JWT_SECRET;

interface FacultyRow extends Record<string, any> {
  id: number;
  employee_id: string;
  name: string;
  email: string;
  password_hash: string;
  role_id: number;
  faculty_type_id: number;
  department: string;
  designation: string;
  doj: string;
  gender: string | null;
  experience_years: number;
  qualification: string | null;
  profile_image: string | null;
  approved: boolean;
  active: boolean;
  deleted: boolean;
  deleted_at: string | null;
  created_by_admin: number | null;
  force_password_reset: boolean;
  last_login: string | null;
  created_at: string;
  assigned_timetable_file_id: number | null;
  role_name: string;
  faculty_type_name: string;
  pending_leave_count: number;
  pending_product_count: number;
}

const SAMPLE_FACULTY_ROWS: FacultyRow[] = [
  {
    id: 1,
    employee_id: 'EMP001',
    name: 'Super Admin',
    email: 'superadmin@example.edu',
    password_hash: '$2b$10$superSecretSuperAdminHashValue1234567890123456789012',
    role_id: 1,
    faculty_type_id: 1,
    department: 'Administration',
    designation: 'Director',
    doj: '2020-01-01',
    gender: 'OTHER',
    experience_years: 15,
    qualification: 'PhD',
    profile_image: null,
    approved: true,
    active: true,
    deleted: false,
    deleted_at: null,
    created_by_admin: null,
    force_password_reset: false,
    last_login: '2026-03-01T10:00:00.000Z',
    created_at: '2020-01-01T00:00:00.000Z',
    assigned_timetable_file_id: null,
    role_name: 'SUPER_ADMIN',
    faculty_type_name: 'Professor',
    pending_leave_count: 0,
    pending_product_count: 0,
  },
  {
    id: 2,
    employee_id: 'EMP002',
    name: 'Admin User',
    email: 'admin@example.edu',
    password_hash: '$2b$10$superSecretAdminHashValue12345678901234567890123456',
    role_id: 2,
    faculty_type_id: 1,
    department: 'CSE',
    designation: 'Associate Professor',
    doj: '2021-06-15',
    gender: 'FEMALE',
    experience_years: 8,
    qualification: 'M.Tech',
    profile_image: null,
    approved: true,
    active: true,
    deleted: false,
    deleted_at: null,
    created_by_admin: 1,
    force_password_reset: false,
    last_login: '2026-03-02T10:00:00.000Z',
    created_at: '2021-06-15T00:00:00.000Z',
    assigned_timetable_file_id: 42,
    role_name: 'ADMIN',
    faculty_type_name: 'Professor',
    pending_leave_count: 1,
    pending_product_count: 2,
  },
  {
    id: 3,
    employee_id: 'EMP003',
    name: 'Pending Faculty',
    email: 'pending@example.edu',
    password_hash: '$2b$10$superSecretPendingFacultyHashValue12345678901234567',
    role_id: 4,
    faculty_type_id: 2,
    department: 'ECE',
    designation: 'Assistant Professor',
    doj: '2026-03-01',
    gender: 'MALE',
    experience_years: 2,
    qualification: 'M.Sc',
    profile_image: null,
    approved: false,
    active: true,
    deleted: false,
    deleted_at: null,
    created_by_admin: null,
    force_password_reset: false,
    last_login: null,
    created_at: '2026-03-01T09:00:00.000Z',
    assigned_timetable_file_id: null,
    role_name: 'FACULTY',
    faculty_type_name: 'Assistant Professor',
    pending_leave_count: 0,
    pending_product_count: 0,
  },
];

function createMockRes() {
  let statusCode = 200;
  let body: any = null;
  const headers: Record<string, string> = {};
  const res: any = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
  };
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
    getHeader: (name: string) => headers[name.toLowerCase()],
  };
}

/**
 * Simulates SQL column projection for `SELECT ... FROM` on `faculty f`.
 * If `f.*` is present, all faculty columns (including `password_hash`) are returned;
 * otherwise only explicitly selected `f.<column>` fields and joined aliases are returned.
 */
function projectFacultyRow(sql: string, row: FacultyRow): Record<string, any> {
  const selectMatch = sql.match(/SELECT\s+([\s\S]*?)\s+FROM\s+/i);
  assert.ok(selectMatch, `Unable to parse SELECT clause from SQL: ${sql}`);
  const selectClause = selectMatch[1];

  const projected: Record<string, any> = {};

  if (/\bf\.\*/.test(selectClause)) {
    for (const [key, value] of Object.entries(row)) {
      if (
        key !== 'role_name' &&
        key !== 'faculty_type_name' &&
        key !== 'pending_leave_count' &&
        key !== 'pending_product_count'
      ) {
        projected[key] = value;
      }
    }
  } else {
    const colRegex = /\bf\.([a-z_]+)\b/gi;
    let match: RegExpExecArray | null;
    while ((match = colRegex.exec(selectClause)) !== null) {
      const col = match[1];
      if (Object.prototype.hasOwnProperty.call(row, col)) {
        projected[col] = row[col];
      }
    }
  }

  if (/\br\.name\s+as\s+role_name\b/i.test(selectClause)) {
    projected.role_name = row.role_name;
  }
  if (/\bft\.name\s+as\s+faculty_type_name\b/i.test(selectClause)) {
    projected.faculty_type_name = row.faculty_type_name;
  }
  if (/\bas\s+pending_leave_count\b/i.test(selectClause)) {
    projected.pending_leave_count = row.pending_leave_count;
  }
  if (/\bas\s+pending_product_count\b/i.test(selectClause)) {
    projected.pending_product_count = row.pending_product_count;
  }

  return projected;
}

afterEach(() => {
  (pool as any).execute = originalExecute;
  clearAuthStatusCache();
  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }
});

after(async () => {
  await pool.end();
});

describe('SAFE_FACULTY_COLUMNS allowlist', () => {
  test('includes all 22 non-secret faculty columns and excludes password_hash and wildcards', () => {
    assert.equal(SAFE_FACULTY_COLUMN_NAMES.length, 22);
    assert.ok(!SAFE_FACULTY_COLUMN_NAMES.includes('password_hash' as any));
    assert.ok(!SAFE_FACULTY_COLUMNS.includes('password_hash'));
    assert.ok(!SAFE_FACULTY_COLUMNS.includes('*'));
    assert.ok(SAFE_FACULTY_COLUMNS.includes('f.assigned_timetable_file_id'));
  });
});

describe('admin read handlers use SAFE_FACULTY_COLUMNS without wildcard faculty selects', () => {
  test('getPendingFaculty selects explicit safe faculty columns', async () => {
    const executedSql: string[] = [];
    (pool as any).execute = async (sql: string) => {
      executedSql.push(sql);
      if (sql.includes('SELECT COUNT(*) as total')) {
        return [[{ total: 1 }], []];
      }
      return [[projectFacultyRow(sql, SAMPLE_FACULTY_ROWS[2])], []];
    };

    const { res, getStatus, getBody, getHeader } = createMockRes();
    await getPendingFaculty({ query: {} } as any, res);

    assert.equal(getStatus(), 200);
    assert.equal(getHeader('x-total-count'), '1');
    assert.equal(executedSql.length, 2);
    assert.ok(executedSql[1].includes(`SELECT ${SAFE_FACULTY_COLUMNS}`));
    assert.ok(!executedSql[1].includes('f.*'));
    assert.ok(!executedSql[1].includes('password_hash'));
    assert.equal(getBody().length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(getBody()[0], 'password_hash'), false);
    assert.equal(getBody()[0].faculty_type_name, 'Assistant Professor');
  });

  test('getAllFaculty selects explicit safe faculty columns', async () => {
    const executedSql: string[] = [];
    (pool as any).execute = async (sql: string) => {
      executedSql.push(sql);
      if (sql.includes('SELECT COUNT(*) as total')) {
        return [[{ total: SAMPLE_FACULTY_ROWS.length }], []];
      }
      return [SAMPLE_FACULTY_ROWS.map((row) => projectFacultyRow(sql, row)), []];
    };

    const { res, getStatus, getBody, getHeader } = createMockRes();
    await getAllFaculty({ query: {} } as any, res);

    assert.equal(getStatus(), 200);
    assert.equal(getHeader('x-total-count'), String(SAMPLE_FACULTY_ROWS.length));
    assert.equal(executedSql.length, 2);
    assert.ok(executedSql[1].includes(`SELECT ${SAFE_FACULTY_COLUMNS}`));
    assert.ok(!executedSql[1].includes('f.*'));
    assert.ok(!executedSql[1].includes('password_hash'));
    assert.equal(getBody().length, 3);
    for (const row of getBody()) {
      assert.equal(Object.prototype.hasOwnProperty.call(row, 'password_hash'), false);
      assert.ok(row.role_name);
      assert.ok(row.faculty_type_name);
    }
  });

  test('getAllUsers selects explicit safe faculty columns in both default and search branches', async () => {
    for (const queryParam of ['', 'Admin']) {
      const executedSql: string[] = [];
      (pool as any).execute = async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes('SELECT COUNT(*) as total')) {
          return [[{ total: SAMPLE_FACULTY_ROWS.length }], []];
        }
        return [SAMPLE_FACULTY_ROWS.map((row) => projectFacultyRow(sql, row)), []];
      };

      const { res, getStatus, getBody } = createMockRes();
      await getAllUsers({ query: { query: queryParam } } as any, res);

      assert.equal(getStatus(), 200);
      assert.equal(executedSql.length, 2);
      const mainSql = executedSql[1];
      assert.ok(mainSql.includes(`SELECT ${SAFE_FACULTY_COLUMNS}`));
      assert.ok(!mainSql.includes('f.*'));
      assert.ok(!mainSql.includes('password_hash'));
      for (const item of getBody().items) {
        assert.equal(Object.prototype.hasOwnProperty.call(item, 'password_hash'), false);
        assert.ok(item.role_name);
        assert.ok(item.faculty_type_name);
      }
    }
  });

  test('getUserById selects explicit safe faculty columns and preserves nested payloads', async () => {
    const executedSql: string[] = [];
    (pool as any).execute = async (sql: string) => {
      executedSql.push(sql);
      if (sql.includes('FROM faculty f')) {
        return [[projectFacultyRow(sql, SAMPLE_FACULTY_ROWS[1])], []];
      }
      if (sql.includes('FROM leave_balances')) {
        return [[{ id: 1, name: 'Casual', code: 'CL', balance: 10 }], []];
      }
      if (sql.includes('FROM leave_applications')) {
        return [[{ id: 11, leave_type: 'Casual', status: 'PENDING' }], []];
      }
      if (sql.includes('FROM product_requests')) {
        return [[{ id: 21, item_name: 'Laptop', status: 'PENDING' }], []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    };

    const { res, getStatus, getBody } = createMockRes();
    await getUserById({ params: { id: '2' } } as any, res);

    assert.equal(getStatus(), 200);
    assert.ok(executedSql[0].includes(`SELECT ${SAFE_FACULTY_COLUMNS}`));
    assert.ok(!executedSql[0].includes('f.*'));
    assert.ok(!executedSql[0].includes('password_hash'));
    assert.equal(Object.prototype.hasOwnProperty.call(getBody(), 'password_hash'), false);
    assert.equal(getBody().id, 2);
    assert.equal(getBody().role_name, 'ADMIN');
    assert.equal(getBody().faculty_type_name, 'Professor');
    assert.equal(getBody().assigned_timetable_file_id, 42);
    assert.equal(getBody().leave_balances.length, 1);
    assert.equal(getBody().pending_leave.length, 1);
    assert.equal(getBody().pending_products.length, 1);
  });
});

describe('HTTP endpoint verification for ADMIN read routes', () => {
  test('all four admin read endpoints return HTTP 200 without password_hash', async () => {
    process.env.JWT_SECRET = 'test-secret-for-admin-projection';
    const adminToken = jwt.sign(
      { id: 2, email: 'admin@example.edu', role: 'ADMIN' },
      process.env.JWT_SECRET
    );

    (pool as any).execute = async (sql: string, params?: any[]) => {
      if (sql.includes('SELECT id, active, deleted, approved FROM faculty WHERE id = ?')) {
        const user = SAMPLE_FACULTY_ROWS.find((r) => r.id === Number(params?.[0]));
        return [user ? [{ id: user.id, active: user.active, deleted: user.deleted, approved: user.approved }] : [], []];
      }
      if (sql.includes('SELECT COUNT(*) as total')) {
        return [[{ total: SAMPLE_FACULTY_ROWS.length }], []];
      }
      if (sql.includes('WHERE f.approved = FALSE AND f.active = TRUE')) {
        return [SAMPLE_FACULTY_ROWS.filter((r) => !r.approved && r.active).map((r) => projectFacultyRow(sql, r)), []];
      }
      if (sql.includes('WHERE f.id = ?')) {
        const user = SAMPLE_FACULTY_ROWS.find((r) => r.id === Number(params?.[0]));
        return [user ? [projectFacultyRow(sql, user)] : [], []];
      }
      if (sql.includes('FROM faculty f') || sql.includes('JOIN faculty f ON f.id = matched.id')) {
        return [SAMPLE_FACULTY_ROWS.map((r) => projectFacultyRow(sql, r)), []];
      }
      if (sql.includes('FROM leave_balances')) return [[{ id: 1, code: 'CL', name: 'Casual' }], []];
      if (sql.includes('FROM leave_applications')) return [[{ id: 10, leave_type: 'Casual' }], []];
      if (sql.includes('FROM product_requests')) return [[{ id: 20, item_name: 'Mouse' }], []];
      throw new Error(`Unexpected SQL: ${sql}`);
    };

    const app = express();
    app.use(express.json());
    app.use('/api', routes);

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${port}`;
      const endpoints = [
        { name: 'GET /api/admin/users', path: '/api/admin/users', extract: (d: any) => d?.items },
        { name: 'GET /api/admin/users?query=Admin', path: '/api/admin/users?query=Admin', extract: (d: any) => d?.items },
        { name: 'GET /api/admin/users/2', path: '/api/admin/users/2', extract: (d: any) => (d && d.id ? [d] : []) },
        { name: 'GET /api/admin/faculty', path: '/api/admin/faculty', extract: (d: any) => d },
        { name: 'GET /api/admin/pending-faculty', path: '/api/admin/pending-faculty', extract: (d: any) => d },
      ];

      for (const ep of endpoints) {
        const res = await fetch(`${baseUrl}${ep.path}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        assert.equal(res.status, 200, `${ep.name} should return HTTP 200`);
        const body = await res.json();
        const records = ep.extract(body);
        assert.ok(Array.isArray(records) && records.length > 0, `${ep.name} should return non-empty records`);
        const exposed = records.filter(
          (r: any) => r && Object.prototype.hasOwnProperty.call(r, 'password_hash')
        );
        assert.equal(exposed.length, 0, `password_hash must not be exposed in ${ep.name}`);
        for (const r of records) {
          assert.ok(r.id && r.email && r.name, `${ep.name} should preserve non-secret faculty fields`);
        }
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});

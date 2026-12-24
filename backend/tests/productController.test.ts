import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/database.js';
import { clearAuthStatusCache } from '../src/middleware/auth.js';
import routes from '../src/routes/index.js';
import { getProductRequestDetails } from '../src/controllers/productController.js';

interface RecordedQuery {
  sql: string;
  params?: any[];
}

function createMockResponse() {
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
    }
  };
  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    }
  };
}

function makeProductRequestRow(id: number, facultyId: number) {
  return {
    id,
    faculty_id: facultyId,
    item_name: 'Oscilloscope',
    quantity: 1,
    reason: 'CANARY_PRODUCT_REASON_USER_A',
    status: 'PENDING',
    faculty_name: 'Dr. User A',
    employee_id: 'EMP101',
    department: 'CSE',
    designation: 'Professor',
    email: 'usera@test.edu',
    admin_name: null
  };
}

describe('productController.getProductRequestDetails authorization and validation', () => {
  const originalPoolExecute = pool.execute.bind(pool);

  beforeEach(() => {
    (pool as any).execute = originalPoolExecute;
  });

  afterEach(() => {
    (pool as any).execute = originalPoolExecute;
  });

  it('returns HTTP 200 for the owning FACULTY user', async () => {
    const queries: RecordedQuery[] = [];
    const row = makeProductRequestRow(1, 101);

    (pool as any).execute = async (sql: string, params?: any[]) => {
      queries.push({ sql, params });
      return [[{ ...row }]];
    };

    const mockRes = createMockResponse();
    await getProductRequestDetails(
      { params: { id: '1' }, user: { id: 101, email: 'usera@test.edu', role: 'FACULTY' } } as any,
      mockRes.res
    );

    assert.equal(mockRes.statusCode, 200);
    assert.equal(queries.length, 1);
    assert.deepEqual(queries[0].params, [1]);
    assert.equal(mockRes.body.reason, 'CANARY_PRODUCT_REASON_USER_A');
  });

  for (const role of ['ADMIN', 'SUPER_ADMIN']) {
    it(`returns HTTP 200 for ${role} reviewer`, async () => {
      const row = makeProductRequestRow(1, 101);
      (pool as any).execute = async () => [[{ ...row }]];

      const mockRes = createMockResponse();
      await getProductRequestDetails(
        { params: { id: '1' }, user: { id: 999, email: `${role.toLowerCase()}@test.edu`, role } } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 200);
      assert.equal(mockRes.body.reason, 'CANARY_PRODUCT_REASON_USER_A');
    });
  }

  for (const role of ['FACULTY', 'HOD']) {
    it(`returns HTTP 403 for unrelated ${role} user without leaking record data`, async () => {
      const row = makeProductRequestRow(1, 101);
      (pool as any).execute = async () => [[{ ...row }]];

      const mockRes = createMockResponse();
      await getProductRequestDetails(
        { params: { id: '1' }, user: { id: 202, email: 'userb@test.edu', role } } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 403);
      assert.deepEqual(mockRes.body, { error: 'Unauthorized' });
      assert.equal(JSON.stringify(mockRes.body).includes('CANARY_PRODUCT_REASON_USER_A'), false);
    });
  }

  it('returns HTTP 200 for an HOD viewing their own product request', async () => {
    const row = makeProductRequestRow(2, 303);
    (pool as any).execute = async () => [[{ ...row }]];

    const mockRes = createMockResponse();
    await getProductRequestDetails(
      { params: { id: '2' }, user: { id: 303, email: 'hod@test.edu', role: 'HOD' } } as any,
      mockRes.res
    );

    assert.equal(mockRes.statusCode, 200);
    assert.equal(mockRes.body.id, 2);
  });

  it('returns HTTP 404 when product request does not exist', async () => {
    (pool as any).execute = async () => [[]];

    const mockRes = createMockResponse();
    await getProductRequestDetails(
      { params: { id: '9999' }, user: { id: 202, email: 'userb@test.edu', role: 'FACULTY' } } as any,
      mockRes.res
    );

    assert.equal(mockRes.statusCode, 404);
    assert.deepEqual(mockRes.body, { error: 'Product request not found' });
  });

  for (const invalidId of ['abc', '0', '-5', '1.2', '1 OR 1=1', '']) {
    it(`rejects invalid product request ID "${invalidId}" with HTTP 400 and 0 DB queries`, async () => {
      const queries: RecordedQuery[] = [];
      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        return [[]];
      };

      const mockRes = createMockResponse();
      await getProductRequestDetails(
        { params: { id: invalidId }, user: { id: 101, email: 'usera@test.edu', role: 'FACULTY' } } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 400);
      assert.equal(typeof mockRes.body.error, 'string');
      assert.equal(queries.length, 0);
    });
  }
});

describe('HTTP detail endpoint authorization (GET /api/leave/:id & GET /api/product-requests/:id)', () => {
  const originalPoolExecute = pool.execute.bind(pool);
  const originalJwtSecret = process.env.JWT_SECRET;
  const TEST_SECRET = 'test-detail-auth-jwt-secret';
  let server: http.Server;
  let baseUrl: string;

  const signToken = (id: number, email: string, role: string) =>
    jwt.sign({ id, email, role, tokenVersion: 1 }, TEST_SECRET, { expiresIn: '1h' });

  const testUsers: Record<number, { email: string; role_name: string }> = {
    1: { email: 'admin@test.edu', role_name: 'ADMIN' },
    2: { email: 'superadmin@test.edu', role_name: 'SUPER_ADMIN' },
    3: { email: 'hod@test.edu', role_name: 'HOD' },
    101: { email: 'usera@test.edu', role_name: 'FACULTY' },
    202: { email: 'userb@test.edu', role_name: 'FACULTY' },
  };

  before(async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    clearAuthStatusCache();

    const app = express();
    app.use(express.json());
    app.use('/api', routes);

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address === 'object');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(() => {
    clearAuthStatusCache();
    (pool as any).execute = async (sql: string, params?: any[]) => {
      if (sql.includes('FROM faculty f') && sql.includes('JOIN roles r ON f.role_id = r.id') && sql.includes('WHERE f.id = ?')) {
        const id = Number(params?.[0]);
        const user = testUsers[id];
        return [user ? [{ id, email: user.email, active: 1, deleted: 0, approved: 1, token_version: 1, role_name: user.role_name }] : []];
      }
      if (sql.includes('FROM leave_applications la')) {
        if (Number(params?.[0]) === 1) {
          return [[{
            id: 1,
            faculty_id: 101,
            leave_type_id: 1,
            reason: 'CANARY_LEAVE_REASON_USER_A',
            status: 'PENDING',
            leave_type: 'Casual Leave',
            leave_code: 'CL',
            faculty_name: 'Dr. User A',
            employee_id: 'EMP101',
            department: 'CSE',
            designation: 'Professor',
            email: 'usera@test.edu',
            faculty_category: 'Teaching',
            reviewer_name: null
          }]];
        }
        return [[]];
      }
      if (sql.includes('FROM leave_adjustments ladj')) {
        return [[{
          id: 501,
          leave_application_id: 1,
          adjustment_date: '2026-01-10',
          period: 'Period 1',
          alternate_faculty_id: 303,
          alternate_faculty_name: 'Dr. Alt'
        }]];
      }
      if (sql.includes('FROM product_requests pr')) {
        if (Number(params?.[0]) === 1) {
          return [[makeProductRequestRow(1, 101)]];
        }
        return [[]];
      }
      throw new Error(`Unexpected SQL in test: ${sql}`);
    };
  });

  afterEach(() => {
    (pool as any).execute = originalPoolExecute;
    clearAuthStatusCache();
  });

  after(async () => {
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it('blocks User B (id=202, FACULTY) from reading User A (id=101) leave and product request records', async () => {
    const tokenA = signToken(101, 'usera@test.edu', 'FACULTY');
    const tokenB = signToken(202, 'userb@test.edu', 'FACULTY');

    const leaveARes = await fetch(`${baseUrl}/api/leave/1`, {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(leaveARes.status, 200);
    const leaveABody = await leaveARes.json();
    assert.equal(leaveABody.reason, 'CANARY_LEAVE_REASON_USER_A');

    const prodARes = await fetch(`${baseUrl}/api/product-requests/1`, {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(prodARes.status, 200);
    const prodABody = await prodARes.json();
    assert.equal(prodABody.reason, 'CANARY_PRODUCT_REASON_USER_A');

    const leaveBRes = await fetch(`${baseUrl}/api/leave/1`, {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert.equal(leaveBRes.status, 403);
    const leaveBText = await leaveBRes.text();
    assert.equal(leaveBText.includes('CANARY_LEAVE_REASON_USER_A'), false);
    assert.deepEqual(JSON.parse(leaveBText), { error: 'Unauthorized' });

    const prodBRes = await fetch(`${baseUrl}/api/product-requests/1`, {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert.equal(prodBRes.status, 403);
    const prodBText = await prodBRes.text();
    assert.equal(prodBText.includes('CANARY_PRODUCT_REASON_USER_A'), false);
    assert.deepEqual(JSON.parse(prodBText), { error: 'Unauthorized' });
  });

  it('allows ADMIN and SUPER_ADMIN on both detail endpoints, and HOD only on leave details', async () => {
    const adminToken = signToken(1, 'admin@test.edu', 'ADMIN');
    const superAdminToken = signToken(2, 'superadmin@test.edu', 'SUPER_ADMIN');
    const hodToken = signToken(3, 'hod@test.edu', 'HOD');

    for (const token of [adminToken, superAdminToken]) {
      const leaveRes = await fetch(`${baseUrl}/api/leave/1`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(leaveRes.status, 200);

      const prodRes = await fetch(`${baseUrl}/api/product-requests/1`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(prodRes.status, 200);
    }

    const hodLeaveRes = await fetch(`${baseUrl}/api/leave/1`, {
      headers: { Authorization: `Bearer ${hodToken}` }
    });
    assert.equal(hodLeaveRes.status, 200);

    const hodProdRes = await fetch(`${baseUrl}/api/product-requests/1`, {
      headers: { Authorization: `Bearer ${hodToken}` }
    });
    assert.equal(hodProdRes.status, 403);
    assert.deepEqual(await hodProdRes.json(), { error: 'Unauthorized' });
  });
});

import test, { describe, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/database.js';
import {
  authenticate,
  invalidateAuthStatusCache,
  clearAuthStatusCache,
  getAuthStatusCacheSize,
  AuthRequest
} from '../src/middleware/auth.js';
import { approveFaculty, rejectFaculty } from '../src/controllers/adminController.js';
import {
  updateUser,
  updateCredentials,
  deleteUser,
  restoreUser,
  promoteUser,
  forceLogout,
  bulkDelete,
  approveUser,
  rejectUser,
  permanentDelete,
  bulkPermanentDelete,
  bulkApprove
} from '../src/controllers/adminUserController.js';

interface FacultyRow {
  id: number;
  active: number | boolean;
  deleted: number | boolean;
  approved: number | boolean;
  email?: string;
  name?: string;
  role?: string;
  role_id?: number;
  role_name?: string;
  token_version?: number;
}

const TEST_JWT_SECRET = 'test-auth-status-cache-secret';

const createToken = (payload: { id: number; email: string; role: string; tokenVersion?: number }) => {
  return jwt.sign({ tokenVersion: 1, ...payload }, TEST_JWT_SECRET, { expiresIn: '1h' });
};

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

const createAuthRequest = (token?: string): AuthRequest => {
  return {
    headers: token ? { authorization: `Bearer ${token}` } : {}
  } as AuthRequest;
};

describe('Auth middleware status TTL cache & invalidation', () => {
  const originalExecute = pool.execute.bind(pool);
  const originalGetConnection = pool.getConnection.bind(pool);
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalTtlMs = process.env.AUTH_STATUS_CACHE_TTL_MS;
  const originalMaxSize = process.env.AUTH_STATUS_CACHE_MAX_SIZE;
  const originalDateNow = Date.now;

  let facultyDb: Map<number, FacultyRow>;
  let authSelectCount: number;
  let failAuthSelectWithError: Error | null;
  let fakeNow: number;

  const stubPool = () => {
    (pool as any).execute = async (sql: string, params?: any[]) => {
      if (sql.includes('FROM faculty f') && sql.includes('JOIN roles r ON f.role_id = r.id')) {
        authSelectCount++;
        if (failAuthSelectWithError) {
          throw failAuthSelectWithError;
        }
        const id = Number(params?.[0]);
        const row = facultyDb.get(id);
        return [
          row
            ? [
                {
                  ...row,
                  email: row.email ?? `user${id}@nit.edu`,
                  role_name: row.role_name ?? row.role ?? 'FACULTY',
                  token_version: row.token_version ?? 1
                }
              ]
            : [],
          []
        ];
      }
      return [[], []];
    };
  };

  const stubConnection = (options?: { failOnCommit?: boolean }) => {
    let committed = false;
    let rolledBack = false;
    let released = false;

    const mockConnection: any = {
      beginTransaction: async () => {},
      commit: async () => {
        if (options?.failOnCommit) {
          throw new Error('Simulated commit failure');
        }
        committed = true;
      },
      rollback: async () => {
        rolledBack = true;
      },
      release: () => {
        released = true;
      },
      execute: async (sql: string, params?: any[]) => {
        if (sql.includes('SELECT id, name FROM roles WHERE name = ?') || sql.includes('SELECT id FROM roles WHERE name = ?')) {
          const roleName = String(params?.[0] || 'FACULTY').toUpperCase();
          const roleIdMap: Record<string, number> = { SUPER_ADMIN: 1, ADMIN: 2, HOD: 3, FACULTY: 4 };
          return [roleIdMap[roleName] ? [{ id: roleIdMap[roleName], name: roleName }] : [], []];
        }
        if (sql.includes('SELECT r.name as role_name') && sql.includes('WHERE f.id = ? AND f.active = TRUE')) {
          const row = facultyDb.get(Number(params?.[0]));
          if (!row || !row.active || row.deleted || !row.approved) {
            return [[], []];
          }
          return [[{ role_name: row.role_name || row.role || 'ADMIN' }], []];
        }
        if (sql.includes('r.name as role_name') && sql.includes('FROM faculty f')) {
          const row = facultyDb.get(Number(params?.[0]));
          if (!row) {
            return [[], []];
          }
          return [[{
            id: row.id,
            role_id: row.role_id ?? 4,
            faculty_type_id: 1,
            approved: row.approved,
            active: row.active,
            deleted: row.deleted,
            email: row.email || 'user@example.com',
            name: row.name || 'User',
            department: 'CSE',
            designation: 'Assistant Professor',
            role_name: row.role_name || row.role || 'FACULTY'
          }], []];
        }
        if (sql.includes('SELECT email FROM faculty WHERE id = ? FOR UPDATE')) {
          const row = facultyDb.get(Number(params?.[0]));
          return [row ? [{ email: row.email || 'user@example.com' }] : [], []];
        }
        if (sql.includes('SELECT deleted, email, name FROM faculty WHERE id = ? FOR UPDATE')) {
          const row = facultyDb.get(Number(params?.[0]));
          return [row ? [{ deleted: row.deleted, email: row.email || 'u@e.com', name: row.name || 'User' }] : [], []];
        }
        if (sql.includes('SELECT approved FROM faculty WHERE id = ? FOR UPDATE')) {
          const row = facultyDb.get(Number(params?.[0]));
          return [row ? [{ approved: row.approved }] : [], []];
        }
        if (sql.includes('SELECT approved, email, name FROM faculty WHERE id = ? FOR UPDATE')) {
          const row = facultyDb.get(Number(params?.[0]));
          return [row ? [{ approved: row.approved, email: row.email || 'u@e.com', name: row.name || 'User' }] : [], []];
        }
        if (sql.includes('SELECT name, email FROM faculty WHERE id = ?')) {
          const row = facultyDb.get(Number(params?.[0]));
          return [row ? [{ name: row.name || 'User', email: row.email || 'u@e.com' }] : [], []];
        }
        if (sql.includes('SELECT approved FROM faculty WHERE id = ?')) {
          const row = facultyDb.get(Number(params?.[0]));
          return [row ? [{ approved: row.approved }] : [], []];
        }
        if (sql.includes('UPDATE faculty SET approved = TRUE')) {
          const id = Number(params?.[params.length - 1]);
          const row = facultyDb.get(id);
          if (row) row.approved = 1;
        } else if (sql.includes('UPDATE faculty SET active = FALSE')) {
          const id = Number(params?.[0]);
          const row = facultyDb.get(id);
          if (row) row.active = 0;
        } else if (sql.includes('UPDATE faculty SET deleted = TRUE')) {
          const id = Number(params?.[0]);
          const row = facultyDb.get(id);
          if (row) row.deleted = 1;
        } else if (sql.includes('UPDATE faculty SET deleted = FALSE')) {
          const id = Number(params?.[0]);
          const row = facultyDb.get(id);
          if (row) row.deleted = 0;
        } else if (sql.includes('token_version = token_version + 1')) {
          const id = Number(params?.[params.length - 1]);
          const row = facultyDb.get(id);
          if (row) {
            row.token_version = (row.token_version ?? 1) + 1;
          }
        } else if (sql.includes('CALL sp_permanent_delete_user')) {
          const id = Number(params?.[0]);
          facultyDb.delete(id);
        }
        return [[], []];
      }
    };

    (pool as any).getConnection = async () => mockConnection;

    return {
      isCommitted: () => committed,
      isRolledBack: () => rolledBack,
      isReleased: () => released
    };
  };

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    delete process.env.AUTH_STATUS_CACHE_TTL_MS;
    delete process.env.AUTH_STATUS_CACHE_MAX_SIZE;

    clearAuthStatusCache();
    facultyDb = new Map<number, FacultyRow>();
    authSelectCount = 0;
    failAuthSelectWithError = null;
    fakeNow = 1_700_000_000_000;
    Date.now = () => fakeNow;

    stubPool();
  });

  afterEach(() => {
    (pool as any).execute = originalExecute;
    (pool as any).getConnection = originalGetConnection;
    Date.now = originalDateNow;
    clearAuthStatusCache();

    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;

    if (originalTtlMs === undefined) delete process.env.AUTH_STATUS_CACHE_TTL_MS;
    else process.env.AUTH_STATUS_CACHE_TTL_MS = originalTtlMs;

    if (originalMaxSize === undefined) delete process.env.AUTH_STATUS_CACHE_MAX_SIZE;
    else process.env.AUTH_STATUS_CACHE_MAX_SIZE = originalMaxSize;
  });

  after(async () => {
    await pool.end();
  });

  test('regression: repeated authenticated requests within TTL execute only one SELECT on faculty', async () => {
    facultyDb.set(101, { id: 101, email: 'alice@nit.edu', active: 1, deleted: 0, approved: 1, role_name: 'FACULTY', token_version: 1 });
    const token = createToken({ id: 101, email: 'alice@nit.edu', role: 'FACULTY' });

    for (let i = 0; i < 10; i++) {
      const req = createAuthRequest(token);
      const res = createMockResponse();
      let nextCalled = false;

      await authenticate(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true, `Request ${i + 1} should call next()`);
      assert.equal(res.getStatus(), 200);
      assert.equal(req.user?.id, 101);
      assert.equal(req.user?.email, 'alice@nit.edu');
      assert.equal(req.user?.role, 'FACULTY');
    }

    assert.equal(authSelectCount, 1, 'Warm cache hits must not query MySQL');
  });

  test('expired cache entries refresh from MySQL and enforce updated status flags', async () => {
    process.env.AUTH_STATUS_CACHE_TTL_MS = '30000';
    facultyDb.set(202, { id: 202, active: 1, deleted: 0, approved: 1 });
    const token = createToken({ id: 202, email: 'bob@nit.edu', role: 'FACULTY' });

    // Initial request populates cache
    let nextCalled = false;
    await authenticate(createAuthRequest(token), createMockResponse(), () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(authSelectCount, 1);

    // Mutate DB directly without invalidation; still within TTL -> cached hit
    facultyDb.set(202, { id: 202, active: 0, deleted: 0, approved: 1 });
    fakeNow += 29_999;

    nextCalled = false;
    await authenticate(createAuthRequest(token), createMockResponse(), () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(authSelectCount, 1);

    // Advance past TTL -> cache miss refreshes from DB and rejects deactivated user
    fakeNow += 1;
    const expiredRes = createMockResponse();
    nextCalled = false;
    await authenticate(createAuthRequest(token), expiredRes, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(authSelectCount, 2);
    assert.equal(expiredRes.getStatus(), 401);
    assert.deepEqual(expiredRes.getBody(), { error: 'Account deactivated or removed' });
  });

  test('enforces bounded LRU eviction when max cache size is exceeded', async () => {
    process.env.AUTH_STATUS_CACHE_MAX_SIZE = '2';

    for (const id of [1, 2, 3]) {
      facultyDb.set(id, { id, active: 1, deleted: 0, approved: 1 });
    }

    const token1 = createToken({ id: 1, email: 'u1@nit.edu', role: 'FACULTY' });
    const token2 = createToken({ id: 2, email: 'u2@nit.edu', role: 'FACULTY' });
    const token3 = createToken({ id: 3, email: 'u3@nit.edu', role: 'FACULTY' });

    // Populate user 1 and user 2
    await authenticate(createAuthRequest(token1), createMockResponse(), () => {});
    await authenticate(createAuthRequest(token2), createMockResponse(), () => {});
    assert.equal(authSelectCount, 2);
    assert.equal(getAuthStatusCacheSize(), 2);

    // Access user 1 again so user 1 becomes MRU and user 2 becomes LRU
    await authenticate(createAuthRequest(token1), createMockResponse(), () => {});
    assert.equal(authSelectCount, 2);

    // Insert user 3 -> evicts LRU (user 2), keeps user 1 and user 3
    await authenticate(createAuthRequest(token3), createMockResponse(), () => {});
    assert.equal(authSelectCount, 3);
    assert.equal(getAuthStatusCacheSize(), 2);

    // User 1 should still be a cache hit
    await authenticate(createAuthRequest(token1), createMockResponse(), () => {});
    assert.equal(authSelectCount, 3);

    // User 2 was evicted -> must query DB again
    await authenticate(createAuthRequest(token2), createMockResponse(), () => {});
    assert.equal(authSelectCount, 4);
    assert.equal(getAuthStatusCacheSize(), 2);
  });

  test('does not cache negative lookup failures when a database error occurs', async () => {
    facultyDb.set(303, { id: 303, active: 1, deleted: 0, approved: 1 });
    const token = createToken({ id: 303, email: 'carol@nit.edu', role: 'FACULTY' });

    // Simulate transient DB error
    failAuthSelectWithError = new Error('ECONNREFUSED');
    const errRes = createMockResponse();
    let nextCalled = false;
    await authenticate(createAuthRequest(token), errRes, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(errRes.getStatus(), 401);
    assert.deepEqual(errRes.getBody(), { error: 'Invalid token' });
    assert.equal(getAuthStatusCacheSize(), 0);

    // DB recovers -> next request succeeds immediately
    failAuthSelectWithError = null;
    const okRes = createMockResponse();
    nextCalled = false;
    await authenticate(createAuthRequest(token), okRes, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(okRes.getStatus(), 200);
    assert.equal(authSelectCount, 2);
    assert.equal(getAuthStatusCacheSize(), 1);
  });

  test('preserves 401 responses for missing token and invalid token', async () => {
    const noTokenRes = createMockResponse();
    await authenticate(createAuthRequest(), noTokenRes, () => {});
    assert.equal(noTokenRes.getStatus(), 401);
    assert.deepEqual(noTokenRes.getBody(), { error: 'No token provided' });

    const badTokenRes = createMockResponse();
    await authenticate(createAuthRequest('not-a-valid-jwt'), badTokenRes, () => {});
    assert.equal(badTokenRes.getStatus(), 401);
    assert.deepEqual(badTokenRes.getBody(), { error: 'Invalid token' });
    assert.equal(authSelectCount, 0);
  });

  test('invalidateAuthStatusCache supports single IDs (number/string) and arrays', async () => {
    for (const id of [10, 20, 30]) {
      facultyDb.set(id, { id, active: 1, deleted: 0, approved: 1 });
      const token = createToken({ id, email: `u${id}@nit.edu`, role: 'FACULTY' });
      await authenticate(createAuthRequest(token), createMockResponse(), () => {});
    }
    assert.equal(getAuthStatusCacheSize(), 3);

    invalidateAuthStatusCache('10');
    assert.equal(getAuthStatusCacheSize(), 2);

    invalidateAuthStatusCache([20, '30']);
    assert.equal(getAuthStatusCacheSize(), 0);
  });

  test('admin mutation endpoints immediately evict affected users and revoke access on next request', async () => {
    const adminUser = { id: 1, email: 'superadmin@nit.edu', role: 'SUPER_ADMIN' };

    const testSingleInvalidation = async (
      name: string,
      userId: number,
      initialRow: FacultyRow,
      handler: (req: AuthRequest, res: any) => Promise<any>,
      reqBody: Record<string, any>,
      expectNextAuthAllowed: boolean,
      expectedError = 'Account deactivated or removed'
    ) => {
      clearAuthStatusCache();
      authSelectCount = 0;
      facultyDb.set(adminUser.id, { id: adminUser.id, active: 1, deleted: 0, approved: 1, role: adminUser.role, role_name: adminUser.role, role_id: 1 });
      const effectiveRole = initialRow.role_name ?? initialRow.role ?? 'FACULTY';
      facultyDb.set(userId, { ...initialRow, role: effectiveRole, role_name: effectiveRole, role_id: initialRow.role_id ?? 4 });
      const token = createToken({ id: userId, email: `user${userId}@nit.edu`, role: effectiveRole });

      // Warm cache
      await authenticate(createAuthRequest(token), createMockResponse(), () => {});
      assert.equal(authSelectCount, 1, `${name}: initial auth should query DB`);
      assert.equal(getAuthStatusCacheSize(), 1, `${name}: cache should contain user`);

      // Execute admin controller action
      const tx = stubConnection();
      const adminReq = {
        params: { id: String(userId) },
        body: reqBody,
        user: adminUser,
        ip: '127.0.0.1'
      } as unknown as AuthRequest;
      const adminRes = createMockResponse();
      await handler(adminReq, adminRes);

      assert.equal(tx.isCommitted(), true, `${name}: transaction should commit`);
      assert.equal(tx.isReleased(), true, `${name}: connection should release`);
      assert.equal(getAuthStatusCacheSize(), 0, `${name}: cache entry must be evicted after commit`);

      // Next request must re-query DB and enforce updated status
      const nextRes = createMockResponse();
      let nextCalled = false;
      await authenticate(createAuthRequest(token), nextRes, () => {
        nextCalled = true;
      });

      assert.equal(authSelectCount, 2, `${name}: post-invalidation auth must query DB`);
      assert.equal(nextCalled, expectNextAuthAllowed, `${name}: unexpected auth outcome`);
      if (!expectNextAuthAllowed) {
        assert.equal(nextRes.getStatus(), 401);
        assert.deepEqual(nextRes.getBody(), { error: expectedError });
      }
    };

    // adminController.ts
    await testSingleInvalidation(
      'approveFaculty',
      401,
      { id: 401, active: 1, deleted: 0, approved: 0 },
      approveFaculty,
      { role: 'FACULTY' },
      true
    );
    await testSingleInvalidation(
      'rejectFaculty',
      402,
      { id: 402, active: 1, deleted: 0, approved: 0 },
      rejectFaculty,
      { reason: 'Invalid registration' },
      false
    );

    // adminUserController.ts single-user handlers
    await testSingleInvalidation(
      'updateCredentials',
      403,
      { id: 403, active: 1, deleted: 0, approved: 1, token_version: 1 },
      updateCredentials,
      { forceReset: true, reason: 'Security reset' },
      false,
      'Session revoked. Please log in again.'
    );
    await testSingleInvalidation(
      'deleteUser',
      404,
      { id: 404, active: 1, deleted: 0, approved: 1 },
      deleteUser,
      { reason: 'Left institute' },
      false
    );
    await testSingleInvalidation(
      'restoreUser',
      405,
      { id: 405, active: 1, deleted: 1, approved: 1 },
      restoreUser,
      {},
      true
    );
    await testSingleInvalidation(
      'forceLogout',
      406,
      { id: 406, active: 1, deleted: 0, approved: 1, token_version: 1 },
      forceLogout,
      {},
      false,
      'Session revoked. Please log in again.'
    );
    await testSingleInvalidation(
      'promoteUser',
      410,
      { id: 410, active: 1, deleted: 0, approved: 1, role_id: 2, role_name: 'ADMIN', token_version: 1 },
      promoteUser,
      { role: 'FACULTY' },
      false,
      'Session revoked. Please log in again.'
    );
    await testSingleInvalidation(
      'updateUser (role changed)',
      411,
      { id: 411, active: 1, deleted: 0, approved: 1, role_id: 2, role_name: 'ADMIN', token_version: 1 },
      updateUser,
      { department: 'CSE', designation: 'Professor', faculty_type_id: 1, role: 'FACULTY' },
      false,
      'Session revoked. Please log in again.'
    );
    await testSingleInvalidation(
      'approveUser',
      407,
      { id: 407, active: 1, deleted: 0, approved: 0 },
      approveUser,
      {},
      true
    );
    await testSingleInvalidation(
      'rejectUser',
      408,
      { id: 408, active: 1, deleted: 0, approved: 0 },
      rejectUser,
      { reason: 'Rejected' },
      false
    );
    await testSingleInvalidation(
      'permanentDelete',
      409,
      { id: 409, active: 1, deleted: 0, approved: 1 },
      permanentDelete,
      { reason: 'Removed permanently' },
      false
    );
  });

  test('bulk admin mutation endpoints evict all affected user IDs after commit', async () => {
    const adminUser = { id: 1, email: 'admin@nit.edu', role: 'ADMIN' };

    const testBulkInvalidation = async (
      name: string,
      ids: number[],
      initialRowFactory: (id: number) => FacultyRow,
      handler: (req: AuthRequest, res: any) => Promise<any>,
      reqBody: Record<string, any>,
      expectNextAuthAllowed: boolean
    ) => {
      clearAuthStatusCache();
      authSelectCount = 0;
      facultyDb.set(adminUser.id, { id: adminUser.id, active: 1, deleted: 0, approved: 1, role: adminUser.role, role_id: 2 });

      for (const id of ids) {
        facultyDb.set(id, initialRowFactory(id));
        const token = createToken({ id, email: `bulk${id}@nit.edu`, role: 'FACULTY' });
        await authenticate(createAuthRequest(token), createMockResponse(), () => {});
      }
      assert.equal(getAuthStatusCacheSize(), ids.length, `${name}: all users should be cached`);

      const tx = stubConnection();
      const adminReq = {
        params: {},
        body: { ids, ...reqBody },
        user: adminUser,
        ip: '127.0.0.1'
      } as unknown as AuthRequest;
      await handler(adminReq, createMockResponse());

      assert.equal(tx.isCommitted(), true, `${name}: transaction should commit`);
      assert.equal(getAuthStatusCacheSize(), 0, `${name}: all affected users must be evicted`);

      for (const id of ids) {
        const token = createToken({ id, email: `bulk${id}@nit.edu`, role: 'FACULTY' });
        const res = createMockResponse();
        let nextCalled = false;
        await authenticate(createAuthRequest(token), res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, expectNextAuthAllowed, `${name}: user ${id} unexpected auth result`);
        if (!expectNextAuthAllowed) {
          assert.equal(res.getStatus(), 401);
          assert.deepEqual(res.getBody(), { error: 'Account deactivated or removed' });
        }
      }
    };

    await testBulkInvalidation(
      'bulkDelete',
      [501, 502],
      (id) => ({ id, active: 1, deleted: 0, approved: 1 }),
      bulkDelete,
      { reason: 'Batch removal' },
      false
    );
    await testBulkInvalidation(
      'bulkPermanentDelete',
      [503, 504],
      (id) => ({ id, active: 1, deleted: 0, approved: 1 }),
      bulkPermanentDelete,
      { reason: 'Batch purge' },
      false
    );
    await testBulkInvalidation(
      'bulkApprove',
      [505, 506],
      (id) => ({ id, active: 1, deleted: 0, approved: 0 }),
      bulkApprove,
      {},
      true
    );
  });

  test('does not evict cache entry if admin transaction fails to commit', async () => {
    facultyDb.set(1, { id: 1, active: 1, deleted: 0, approved: 1, role: 'ADMIN', role_id: 2 });
    facultyDb.set(601, { id: 601, active: 1, deleted: 0, approved: 1, role: 'FACULTY', role_id: 4 });
    const token = createToken({ id: 601, email: 'safe@nit.edu', role: 'FACULTY' });
    await authenticate(createAuthRequest(token), createMockResponse(), () => {});
    assert.equal(getAuthStatusCacheSize(), 1);

    const tx = stubConnection({ failOnCommit: true });
    const adminReq = {
      params: { id: '601' },
      body: { reason: 'Should rollback' },
      user: { id: 1, email: 'admin@nit.edu', role: 'ADMIN' },
      ip: '127.0.0.1'
    } as unknown as AuthRequest;
    const adminRes = createMockResponse();
    await deleteUser(adminReq, adminRes);

    assert.equal(tx.isRolledBack(), true);
    assert.equal(adminRes.getStatus(), 500);
    assert.equal(getAuthStatusCacheSize(), 1, 'Failed transaction must not invalidate cache');
  });

  test('benchmark: reduces auth DB SELECT queries by >90% under steady authenticated traffic', async () => {
    const totalRequests = 100;
    const userCount = 5;

    const tokens: string[] = [];
    for (let id = 1; id <= userCount; id++) {
      facultyDb.set(id, { id, active: 1, deleted: 0, approved: 1 });
      tokens.push(createToken({ id, email: `bench${id}@nit.edu`, role: 'FACULTY' }));
    }

    for (let i = 0; i < totalRequests; i++) {
      const token = tokens[i % userCount];
      let nextCalled = false;
      await authenticate(createAuthRequest(token), createMockResponse(), () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);
    }

    const baselineQueriesWithoutCache = totalRequests;
    const actualQueriesWithCache = authSelectCount;
    const reductionRatio = (baselineQueriesWithoutCache - actualQueriesWithCache) / baselineQueriesWithoutCache;

    assert.equal(actualQueriesWithCache, userCount);
    assert.ok(
      reductionRatio > 0.9,
      `Expected >90% query reduction, got ${(reductionRatio * 100).toFixed(1)}% (${actualQueriesWithCache}/${baselineQueriesWithoutCache})`
    );
  });
});

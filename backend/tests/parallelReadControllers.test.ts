import test, { after, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/database.js';
import {
  getDashboardSummary,
  getNotificationCount,
  getNotifications
} from '../src/controllers/dashboardController.js';
import {
  getAllUsers,
  getUserById
} from '../src/controllers/adminUserController.js';
import { getAdminLogs } from '../src/controllers/adminLogsController.js';
import { getMyFiles } from '../src/controllers/vaultifyController.js';
import { getMyTimetables } from '../src/controllers/timetableFileController.js';
import { SAFE_FACULTY_COLUMNS } from '../src/utils/facultyColumns.js';

const originalExecute = pool.execute.bind(pool);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface RecordedCall {
  sql: string;
  params: any[] | undefined;
}

function createMockRes() {
  let statusCode = 200;
  let body: any = null;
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
    getStatus: () => statusCode,
    getBody: () => body
  };
}

function stubPoolExecute(
  handler: (sql: string, params: any[] | undefined, callIndex: number) => [any[], any[]] | Promise<[any[], any[]]>,
  delayMs = 20
) {
  let inFlight = 0;
  let peakInFlight = 0;
  const calls: RecordedCall[] = [];

  (pool as any).execute = async (sql: string, params?: any[]) => {
    const callIndex = calls.length;
    calls.push({ sql, params: params ? [...params] : undefined });
    inFlight++;
    if (inFlight > peakInFlight) {
      peakInFlight = inFlight;
    }
    try {
      await sleep(delayMs);
      return await handler(sql, params, callIndex);
    } finally {
      inFlight--;
    }
  };

  return {
    calls,
    getPeakInFlight: () => peakInFlight
  };
}

afterEach(() => {
  (pool as any).execute = originalExecute;
});

after(async () => {
  await pool.end();
});

describe('dashboardController parallel read queries', () => {
  test('getDashboardSummary dispatches 4 queries concurrently for ADMIN and preserves payload shape', async () => {
    const balances = [{ leave_type_id: 1, code: 'CL', name: 'Casual', year: 2026, balance: 12, reserved: 2, available: 10 }];
    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('FROM leave_balances')) return [balances, []];
      if (sql.includes('FROM product_requests')) return [[{ count: 4 }], []];
      if (sql.includes('FROM leave_applications')) return [[{ count: 7 }], []];
      if (sql.includes('FROM faculty')) return [[{ count: 2 }], []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getDashboardSummary({ user: { id: 10, role: 'ADMIN' } } as any, res);

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 4);
    assert.equal(tracker.getPeakInFlight(), 4);
    assert.deepEqual(getBody(), {
      facultyId: 10,
      leaveBalances: balances,
      pendingProductRequestsCount: 4,
      pendingLeaveCount: 7,
      pendingFacultyCount: 2
    });
  });

  test('getDashboardSummary dispatches 3 queries concurrently for FACULTY and keeps pendingFacultyCount at 0', async () => {
    const balances = [{ leave_type_id: 2, code: 'SL', name: 'Sick', year: 2026, balance: 8, reserved: 0, available: 8 }];
    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('FROM leave_balances')) return [balances, []];
      if (sql.includes('FROM product_requests')) return [[{ count: 1 }], []];
      if (sql.includes('FROM leave_applications')) return [[{ count: 3 }], []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getDashboardSummary({ user: { id: 22, role: 'FACULTY' } } as any, res);

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 3);
    assert.equal(tracker.getPeakInFlight(), 3);
    for (const call of tracker.calls) {
      assert.deepEqual(call.params, [22]);
    }
    assert.deepEqual(getBody(), {
      facultyId: 22,
      leaveBalances: balances,
      pendingProductRequestsCount: 1,
      pendingLeaveCount: 3,
      pendingFacultyCount: 0
    });
  });

  test('getNotificationCount dispatches 3 COUNT(*) queries concurrently for SUPER_ADMIN', async () => {
    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('FROM leave_applications')) return [[{ count: 5 }], []];
      if (sql.includes('FROM product_requests')) return [[{ count: 3 }], []];
      if (sql.includes('FROM faculty')) return [[{ count: 2 }], []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getNotificationCount({ user: { id: 1, role: 'SUPER_ADMIN' } } as any, res);

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 3);
    assert.equal(tracker.getPeakInFlight(), 3);
    assert.deepEqual(getBody(), {
      total: 10,
      pendingLeaves: 5,
      pendingProducts: 3,
      pendingFaculty: 2
    });
  });

  test('getNotificationCount returns total 0 without querying DB for FACULTY', async () => {
    const tracker = stubPoolExecute(() => [[], []]);
    const { res, getStatus, getBody } = createMockRes();
    await getNotificationCount({ user: { id: 5, role: 'FACULTY' } } as any, res);

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 0);
    assert.deepEqual(getBody(), { total: 0 });
  });

  test('getNotifications dispatches 3 queries concurrently and sorts combined list by created_at DESC', async () => {
    const leaveItem = { id: 1, faculty_name: 'Alice', created_at: '2026-03-02T10:00:00.000Z', type: 'LEAVE' };
    const productItem = { id: 2, faculty_name: 'Bob', created_at: '2026-03-04T10:00:00.000Z', type: 'PRODUCT' };
    const userItem = { id: 3, faculty_name: 'Carol', created_at: '2026-03-03T10:00:00.000Z', type: 'USER' };

    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('FROM leave_applications')) return [[leaveItem], []];
      if (sql.includes('FROM product_requests')) return [[productItem], []];
      if (sql.includes('FROM faculty')) return [[userItem], []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getNotifications({ user: { id: 1, role: 'ADMIN' } } as any, res);

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 3);
    assert.equal(tracker.getPeakInFlight(), 3);
    assert.deepEqual(getBody(), {
      notifications: [productItem, userItem, leaveItem],
      total: 3
    });
  });

  test('getDashboardSummary returns 500 when a concurrent query fails', async () => {
    stubPoolExecute((sql) => {
      if (sql.includes('FROM product_requests')) {
        return Promise.reject(new Error('DB connection lost'));
      }
      return [[{ count: 0 }], []];
    });

    const { res, getStatus, getBody } = createMockRes();
    await getDashboardSummary({ user: { id: 1, role: 'ADMIN' } } as any, res);

    assert.equal(getStatus(), 500);
    assert.deepEqual(getBody(), { error: 'DB connection lost' });
  });
});

describe('adminUserController parallel read queries', () => {
  test('getAllUsers dispatches count and paginated user queries concurrently', async () => {
    const rows = [{ id: 1, name: 'Dr. Ada', role_name: 'FACULTY' }];
    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('SELECT COUNT(*) as total')) return [[{ total: 17 }], []];
      if (sql.includes(`SELECT ${SAFE_FACULTY_COLUMNS}`)) return [rows, []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getAllUsers(
      {
        query: {
          query: 'Ada',
          status: 'active',
          role: 'FACULTY',
          department: 'CSE',
          page: '2',
          pageSize: '10'
        }
      } as any,
      res
    );

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 2);
    assert.equal(tracker.getPeakInFlight(), 2);
    assert.deepEqual(tracker.calls[0].params, ['FACULTY', 'CSE', 'Ada%', 'Ada%', 'FACULTY', 'CSE', '%Ada%']);
    assert.deepEqual(tracker.calls[1].params, ['FACULTY', 'CSE', 'Ada%', 'Ada%', 'FACULTY', 'CSE', '%Ada%']);
    assert.deepEqual(getBody(), {
      total: 17,
      page: 2,
      pageSize: 10,
      items: rows
    });
  });

  test('getUserById returns 404 without running detail queries when user is missing', async () => {
    const tracker = stubPoolExecute(() => [[], []]);
    const { res, getStatus, getBody } = createMockRes();

    await getUserById({ params: { id: '999' } } as any, res);

    assert.equal(getStatus(), 404);
    assert.equal(tracker.calls.length, 1);
    assert.equal(tracker.getPeakInFlight(), 1);
    assert.deepEqual(getBody(), { error: 'User not found' });
  });

  test('getUserById checks user first then runs 3 detail queries concurrently', async () => {
    const user = { id: 5, name: 'Dr. Grace', role_name: 'FACULTY', faculty_type_name: 'Regular' };
    const balances = [{ id: 1, name: 'Casual', code: 'CL', balance: 10 }];
    const pendingLeave = [{ id: 11, leave_type: 'Casual', status: 'PENDING' }];
    const pendingProducts = [{ id: 21, item_name: 'Monitor', status: 'PENDING' }];

    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('FROM faculty f')) return [[user], []];
      if (sql.includes('FROM leave_balances')) return [balances, []];
      if (sql.includes('FROM leave_applications')) return [pendingLeave, []];
      if (sql.includes('FROM product_requests')) return [pendingProducts, []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getUserById({ params: { id: '5' } } as any, res);

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 4);
    assert.equal(tracker.getPeakInFlight(), 3);
    assert.ok(tracker.calls[0].sql.includes('FROM faculty f'));
    assert.deepEqual(getBody(), {
      ...user,
      leave_balances: balances,
      pending_leave: pendingLeave,
      pending_products: pendingProducts
    });
  });
});

describe('adminLogsController, vaultifyController, timetableFileController parallel read queries', () => {
  test('getAdminLogs builds separate count and list queries and runs them concurrently', async () => {
    const items = [{ id: 101, action_type: 'CREATE_USER', admin_name: 'Root' }];
    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('COUNT(*) as total')) return [[{ total: 99 }], []];
      if (sql.includes('FROM admin_logs al')) return [items, []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getAdminLogs(
      {
        query: {
          adminId: '1',
          resource_type: 'faculty',
          action_type: 'CREATE',
          from: '2026-01-01',
          to: '2026-12-31',
          page: '2',
          pageSize: '20'
        }
      } as any,
      res
    );

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 2);
    assert.equal(tracker.getPeakInFlight(), 2);
    assert.ok(tracker.calls[0].sql.includes('COUNT(*) as total'));
    assert.ok(!tracker.calls[0].sql.includes('ORDER BY'));
    assert.ok(!tracker.calls[0].sql.includes('LIMIT'));
    assert.ok(tracker.calls[1].sql.includes('ORDER BY al.created_at DESC LIMIT 20 OFFSET 20'));
    assert.deepEqual(getBody(), {
      total: 99,
      page: 2,
      pageSize: 20,
      items
    });
  });

  test('getMyFiles dispatches row query and COUNT(*) query concurrently', async () => {
    const files = [{ id: 7, title: 'Notes', original_filename: 'notes.pdf' }];
    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('SELECT COUNT(*) as total')) return [[{ total: 14 }], []];
      if (sql.includes('FROM vault_files vf')) return [files, []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getMyFiles(
      {
        user: { id: 8, role: 'FACULTY' },
        query: { query: 'Notes', category: '3', visibility: 'PRIVATE', page: '1', pageSize: '10' }
      } as any,
      res
    );

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 2);
    assert.equal(tracker.getPeakInFlight(), 2);
    assert.deepEqual(tracker.calls[0].params, [8, '+Notes*', 3, 'PRIVATE']);
    assert.deepEqual(tracker.calls[1].params, [8]);
    assert.deepEqual(getBody(), {
      files,
      total: 14,
      page: 1,
      pageSize: 10
    });
  });

  test('getMyTimetables dispatches row query and COUNT(*) query concurrently', async () => {
    const files = [{ id: 9, title: 'Spring Schedule', original_filename: 'spring.pdf' }];
    const tracker = stubPoolExecute((sql) => {
      if (sql.includes('SELECT COUNT(*) as total')) return [[{ total: 6 }], []];
      if (sql.includes('FROM timetable_files')) return [files, []];
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const { res, getStatus, getBody } = createMockRes();
    await getMyTimetables(
      {
        user: { id: 12, role: 'FACULTY' },
        query: { year: '2026', semester: 'Spring', page: '1', pageSize: '15' }
      } as any,
      res
    );

    assert.equal(getStatus(), 200);
    assert.equal(tracker.calls.length, 2);
    assert.equal(tracker.getPeakInFlight(), 2);
    assert.deepEqual(tracker.calls[0].params, [12, '2026', 'Spring']);
    assert.deepEqual(tracker.calls[1].params, [12]);
    assert.deepEqual(getBody(), {
      files,
      total: 6,
      page: 1,
      pageSize: 15
    });
  });
});

import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import express from 'express';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/database.js';
import routes from '../src/routes/index.js';
import { clearAuthStatusCache, AuthRequest } from '../src/middleware/auth.js';
import { createTimetableEntry } from '../src/controllers/timetableController.js';

const TEST_JWT_SECRET = 'test-timetable-auth-secret';

const VALID_PAYLOAD = {
  course_id: 101,
  faculty_id: 1,
  day_of_week: 'MON',
  start_time: '09:00:00',
  end_time: '10:00:00',
  room_no: 'VERIFY-ROOM-1',
  mode: 'OFFLINE',
};

const signToken = (payload: { id: number; email: string; role: string }) =>
  jwt.sign({ ...payload, tokenVersion: 1 }, TEST_JWT_SECRET, { expiresIn: '5m' });

const TEST_USERS: Record<number, { email: string; role_name: string }> = {
  2: { email: 'faculty2@example.test', role_name: 'FACULTY' },
  3: { email: 'hod@example.test', role_name: 'HOD' },
  10: { email: 'admin@example.test', role_name: 'ADMIN' },
  11: { email: 'super_admin@example.test', role_name: 'SUPER_ADMIN' },
};

const startApp = async (app: express.Express) => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const close = () =>
    new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  return { baseUrl, close };
};

interface RecordedInsert {
  sql: string;
  params: any[];
}

describe('POST /api/timetable authorization, validation, and audit logging', () => {
  const originalPoolExecute = pool.execute.bind(pool);
  const originalPoolGetConnection = pool.getConnection.bind(pool);
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalConsoleLog = console.log;

  let baseUrl: string;
  let closeServer: () => Promise<void>;
  let timetableInserts: RecordedInsert[];
  let adminLogInserts: RecordedInsert[];
  let getConnectionCount: number;
  let committed: boolean;
  let rolledBack: boolean;
  let released: boolean;

  before(async () => {
    console.log = () => {};
    const app = express();
    app.use(express.json());
    app.use('/api', routes);
    const started = await startApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    clearAuthStatusCache();
    timetableInserts = [];
    adminLogInserts = [];
    getConnectionCount = 0;
    committed = false;
    rolledBack = false;
    released = false;

    (pool as any).execute = async (sql: string, params?: any[]) => {
      if (sql.includes('FROM faculty f') && sql.includes('JOIN roles r ON f.role_id = r.id') && sql.includes('WHERE f.id = ?')) {
        const id = Number(params?.[0]);
        const user = TEST_USERS[id];
        return [
          user
            ? [{ id, email: user.email, active: 1, deleted: 0, approved: 1, token_version: 1, role_name: user.role_name }]
            : [],
          [],
        ];
      }
      return [[], []];
    };

    (pool as any).getConnection = async () => {
      getConnectionCount++;
      return {
        beginTransaction: async () => {},
        execute: async (sql: string, params: any[] = []) => {
          if (sql.includes('INSERT INTO timetable')) {
            timetableInserts.push({ sql, params });
            return [{ insertId: 100 + timetableInserts.length }, []];
          }
          if (sql.includes('INSERT INTO admin_logs')) {
            adminLogInserts.push({ sql, params });
            return [{ insertId: 500 + adminLogInserts.length }, []];
          }
          return [[], []];
        },
        commit: async () => {
          committed = true;
        },
        rollback: async () => {
          rolledBack = true;
        },
        release: () => {
          released = true;
        },
      };
    };
  });

  afterEach(() => {
    clearAuthStatusCache();
    (pool as any).execute = originalPoolExecute;
    (pool as any).getConnection = originalPoolGetConnection;
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
  });

  after(async () => {
    console.log = originalConsoleLog;
    await closeServer();
    await pool.end();
  });

  it('rejects unauthenticated requests with HTTP 401 and zero inserts', async () => {
    const res = await fetch(`${baseUrl}/api/timetable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(VALID_PAYLOAD),
    });

    assert.equal(res.status, 401);
    assert.equal(getConnectionCount, 0);
    assert.equal(timetableInserts.length, 0);
    assert.equal(adminLogInserts.length, 0);
  });

  it('rejects FACULTY targeting another faculty_id with HTTP 403 and zero inserts', async () => {
    const facultyToken = signToken({
      id: 2,
      email: 'faculty2@example.test',
      role: 'FACULTY',
    });

    const res = await fetch(`${baseUrl}/api/timetable`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facultyToken}`,
      },
      body: JSON.stringify(VALID_PAYLOAD),
    });

    const data = (await res.json()) as any;
    assert.equal(res.status, 403);
    assert.equal(data.error, 'Access denied');
    assert.equal(getConnectionCount, 0);
    assert.equal(timetableInserts.length, 0);
    assert.equal(adminLogInserts.length, 0);
  });

  it('rejects FACULTY targeting own faculty_id with HTTP 403 and zero inserts', async () => {
    const facultyToken = signToken({
      id: 2,
      email: 'faculty2@example.test',
      role: 'FACULTY',
    });

    const res = await fetch(`${baseUrl}/api/timetable`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facultyToken}`,
      },
      body: JSON.stringify({ ...VALID_PAYLOAD, faculty_id: 2 }),
    });

    assert.equal(res.status, 403);
    assert.equal(getConnectionCount, 0);
    assert.equal(timetableInserts.length, 0);
    assert.equal(adminLogInserts.length, 0);
  });

  it('rejects HOD role with HTTP 403 and zero inserts (aligned with PUT/DELETE)', async () => {
    const hodToken = signToken({
      id: 3,
      email: 'hod@example.test',
      role: 'HOD',
    });

    const res = await fetch(`${baseUrl}/api/timetable`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hodToken}`,
      },
      body: JSON.stringify(VALID_PAYLOAD),
    });

    assert.equal(res.status, 403);
    assert.equal(getConnectionCount, 0);
    assert.equal(timetableInserts.length, 0);
    assert.equal(adminLogInserts.length, 0);
  });

  for (const role of ['ADMIN', 'SUPER_ADMIN'] as const) {
    it(`allows ${role} to create timetable entry with HTTP 201 and logs TIMETABLE_ASSIGN to admin_logs`, async () => {
      const token = signToken({
        id: role === 'ADMIN' ? 10 : 11,
        email: `${role.toLowerCase()}@example.test`,
        role,
      });

      const res = await fetch(`${baseUrl}/api/timetable`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(VALID_PAYLOAD),
      });

      const data = (await res.json()) as any;
      assert.equal(res.status, 201);
      assert.equal(data.message, 'Timetable entry created');
      assert.equal(data.id, 101);
      assert.equal(getConnectionCount, 1);
      assert.equal(timetableInserts.length, 1);
      assert.deepEqual(timetableInserts[0].params, [
        101,
        1,
        'MON',
        '09:00:00',
        '10:00:00',
        'VERIFY-ROOM-1',
        'OFFLINE',
        role === 'ADMIN' ? 10 : 11,
      ]);

      assert.equal(adminLogInserts.length, 1);
      assert.equal(adminLogInserts[0].params[0], role === 'ADMIN' ? 10 : 11);
      assert.equal(adminLogInserts[0].params[1], 101);
      const loggedPayload = JSON.parse(adminLogInserts[0].params[2]);
      assert.equal(loggedPayload.course_id, 101);
      assert.equal(loggedPayload.faculty_id, 1);
      assert.equal(loggedPayload.day_of_week, 'MON');
      assert.equal(loggedPayload.start_time, '09:00:00');
      assert.equal(loggedPayload.end_time, '10:00:00');
      assert.equal(loggedPayload.room_no, 'VERIFY-ROOM-1');
      assert.equal(loggedPayload.mode, 'OFFLINE');

      assert.equal(committed, true);
      assert.equal(rolledBack, false);
      assert.equal(released, true);
    });
  }

  const invalidCases: Array<{ name: string; body: Record<string, unknown> }> = [
    { name: 'missing course_id', body: { ...VALID_PAYLOAD, course_id: undefined } },
    { name: 'non-positive course_id', body: { ...VALID_PAYLOAD, course_id: 0 } },
    { name: 'missing faculty_id', body: { ...VALID_PAYLOAD, faculty_id: undefined } },
    { name: 'boolean faculty_id', body: { ...VALID_PAYLOAD, faculty_id: true } },
    { name: 'invalid day_of_week', body: { ...VALID_PAYLOAD, day_of_week: 'SUN' } },
    { name: 'missing start_time', body: { ...VALID_PAYLOAD, start_time: '' } },
    { name: 'invalid start_time format', body: { ...VALID_PAYLOAD, start_time: '25:00:00' } },
    { name: 'missing end_time', body: { ...VALID_PAYLOAD, end_time: undefined } },
    { name: 'end_time before start_time', body: { ...VALID_PAYLOAD, start_time: '10:00:00', end_time: '09:00:00' } },
    { name: 'end_time equal to start_time', body: { ...VALID_PAYLOAD, start_time: '09:00:00', end_time: '09:00:00' } },
    { name: 'invalid mode', body: { ...VALID_PAYLOAD, mode: 'HYBRID' } },
    { name: 'overlong room_no', body: { ...VALID_PAYLOAD, room_no: 'R'.repeat(51) } },
  ];

  for (const testCase of invalidCases) {
    it(`returns HTTP 400 for ${testCase.name} without touching DB`, async () => {
      const adminToken = signToken({
        id: 10,
        email: 'admin@example.test',
        role: 'ADMIN',
      });

      const res = await fetch(`${baseUrl}/api/timetable`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(testCase.body),
      });

      const data = (await res.json()) as any;
      assert.equal(res.status, 400);
      assert.equal(typeof data.error, 'string');
      assert.equal(getConnectionCount, 0);
      assert.equal(timetableInserts.length, 0);
      assert.equal(adminLogInserts.length, 0);
    });
  }

  it('enforces defense-in-depth role check when createTimetableEntry is called directly', async () => {
    let statusCode = 200;
    let body: any;
    const req = {
      user: { id: 2, email: 'faculty2@example.test', role: 'FACULTY' },
      body: VALID_PAYLOAD,
    } as AuthRequest;
    const res: any = {
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(payload: any) {
        body = payload;
        return res;
      },
    };

    await createTimetableEntry(req, res);

    assert.equal(statusCode, 403);
    assert.deepEqual(body, { error: 'Access denied' });
    assert.equal(getConnectionCount, 0);
    assert.equal(timetableInserts.length, 0);
    assert.equal(adminLogInserts.length, 0);
  });
});

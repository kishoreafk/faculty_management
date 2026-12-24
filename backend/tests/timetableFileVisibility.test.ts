import { describe, it, before, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import express, { RequestHandler } from 'express';
import { pool } from '../src/config/database.js';
import { AuthRequest } from '../src/middleware/auth.js';
import {
  uploadTimetable,
  downloadTimetable,
  previewTimetable,
} from '../src/controllers/timetableFileController.js';
import { createUploadMiddleware } from '../src/middleware/upload.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TIMETABLE_BASE = path.join(__dirname, '../uploads/timetables');

const UPLOADER_ID = 990101;
const SAME_DEPT_FACULTY_ID = 990102;
const OTHER_DEPT_FACULTY_ID = 990103;
const ADMIN_ID = 990104;
const SUPER_ADMIN_ID = 990105;
const ASSIGNED_FACULTY_ID = 990106;

const dynamicAuth: RequestHandler = (req, _res, next) => {
  const userId = Number(req.header('x-test-user-id') || UPLOADER_ID);
  const role = req.header('x-test-user-role') || 'FACULTY';
  (req as AuthRequest).user = {
    id: userId,
    email: `user-${userId}@test.edu`,
    role,
  };
  next();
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

interface MockTimetableRow {
  id: number;
  uploaded_by: number;
  stored_filename: string;
  original_filename: string;
  mime_type: string;
  visibility: string;
  year: string;
  created_at: string;
  department: string | null;
  user_department: string | null;
  assigned_timetable_file_id: number | null;
}

describe('Timetable department visibility enforcement and upload validation', () => {
  let tempUploadDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;
  const fileBytes = Buffer.from('%PDF-1.4\nDepartment scoped timetable payload\n');
  const storedFilename = 'dept-visibility-test_v1.pdf';
  const year = '2026';

  const writeFixtureFile = async () => {
    const dir = path.join(TIMETABLE_BASE, UPLOADER_ID.toString(), year);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, storedFilename), fileBytes);
  };

  before(async () => {
    tempUploadDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'timetable-vis-test-'));

    const app = express();
    app.use(express.json());
    const upload = createUploadMiddleware(5 * 1024 * 1024, tempUploadDir);

    app.post('/api/timetables/upload', dynamicAuth, upload.single('file'), uploadTimetable);
    app.get('/api/timetables/:id/download', dynamicAuth, downloadTimetable);
    app.get('/api/timetables/:id/preview', dynamicAuth, previewTimetable);

    const started = await startApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  afterEach(async () => {
    mock.restoreAll();
    await fs.promises.rm(path.join(TIMETABLE_BASE, UPLOADER_ID.toString()), {
      recursive: true,
      force: true,
    });
  });

  after(async () => {
    await closeServer();
    await fs.promises.rm(tempUploadDir, { recursive: true, force: true });
    await pool.end();
  });

  const mockFileLookup = (row: MockTimetableRow, onQuery?: (sql: string, params?: any[]) => void) => {
    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('FROM timetable_files tf')) {
        onQuery?.(sql, params);
        return [[row], []];
      }
      if (sql.includes('INSERT INTO timetable_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
  };

  const makeRow = (overrides: Partial<MockTimetableRow> = {}): MockTimetableRow => ({
    id: 101,
    uploaded_by: UPLOADER_ID,
    stored_filename: storedFilename,
    original_filename: 'cse-timetable.pdf',
    mime_type: 'application/pdf',
    visibility: 'DEPARTMENT',
    year,
    created_at: new Date().toISOString(),
    department: 'CSE',
    user_department: 'ECE',
    assigned_timetable_file_id: null,
    ...overrides,
  });

  it('denies cross-department faculty (HTTP 403) on both download and preview for DEPARTMENT timetables', async () => {
    await writeFixtureFile();
    const capturedQueries: Array<{ sql: string; params?: any[] }> = [];

    mockFileLookup(
      makeRow({ visibility: 'DEPARTMENT', department: 'CSE', user_department: 'ECE' }),
      (sql, params) => capturedQueries.push({ sql, params })
    );

    const headers = {
      'x-test-user-id': String(OTHER_DEPT_FACULTY_ID),
      'x-test-user-role': 'FACULTY',
    };

    const downloadRes = await fetch(`${baseUrl}/api/timetables/101/download`, { headers });
    assert.equal(downloadRes.status, 403);
    assert.deepEqual(await downloadRes.json(), { error: 'Access denied' });

    const previewRes = await fetch(`${baseUrl}/api/timetables/101/preview`, { headers });
    assert.equal(previewRes.status, 403);
    assert.deepEqual(await previewRes.json(), { error: 'Access denied' });

    assert.equal(capturedQueries.length, 2);
    for (const q of capturedQueries) {
      assert.match(q.sql, /JOIN faculty uf ON uf\.id = \?/i);
      assert.match(q.sql, /uf\.department AS user_department/i);
      assert.match(q.sql, /uf\.assigned_timetable_file_id/i);
      assert.deepEqual(q.params, [OTHER_DEPT_FACULTY_ID, '101']);
    }
  });

  it('allows same-department faculty (HTTP 200) on both download and preview for DEPARTMENT timetables', async () => {
    await writeFixtureFile();
    mockFileLookup(makeRow({ visibility: 'DEPARTMENT', department: 'CSE', user_department: 'CSE' }));

    const headers = {
      'x-test-user-id': String(SAME_DEPT_FACULTY_ID),
      'x-test-user-role': 'FACULTY',
    };

    const downloadRes = await fetch(`${baseUrl}/api/timetables/101/download`, { headers });
    assert.equal(downloadRes.status, 200);
    assert.deepEqual(Buffer.from(await downloadRes.arrayBuffer()), fileBytes);

    const previewRes = await fetch(`${baseUrl}/api/timetables/101/preview`, { headers });
    assert.equal(previewRes.status, 200);
    assert.deepEqual(Buffer.from(await previewRes.arrayBuffer()), fileBytes);
  });

  it('allows owner, ADMIN, SUPER_ADMIN, and explicitly assigned faculty for DEPARTMENT timetables', async () => {
    await writeFixtureFile();

    // 1. Owner
    mockFileLookup(makeRow({ visibility: 'DEPARTMENT', department: 'CSE', user_department: 'CSE' }));
    for (const route of ['download', 'preview']) {
      const res = await fetch(`${baseUrl}/api/timetables/101/${route}`, {
        headers: { 'x-test-user-id': String(UPLOADER_ID), 'x-test-user-role': 'FACULTY' },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), fileBytes);
    }
    mock.restoreAll();

    // 2. ADMIN from another department
    mockFileLookup(makeRow({ visibility: 'DEPARTMENT', department: 'CSE', user_department: 'MECH' }));
    for (const route of ['download', 'preview']) {
      const res = await fetch(`${baseUrl}/api/timetables/101/${route}`, {
        headers: { 'x-test-user-id': String(ADMIN_ID), 'x-test-user-role': 'ADMIN' },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), fileBytes);
    }
    mock.restoreAll();

    // 3. SUPER_ADMIN from another department
    mockFileLookup(makeRow({ visibility: 'DEPARTMENT', department: 'CSE', user_department: null }));
    for (const route of ['download', 'preview']) {
      const res = await fetch(`${baseUrl}/api/timetables/101/${route}`, {
        headers: { 'x-test-user-id': String(SUPER_ADMIN_ID), 'x-test-user-role': 'SUPER_ADMIN' },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), fileBytes);
    }
    mock.restoreAll();

    // 4. Explicitly assigned faculty from another department
    mockFileLookup(
      makeRow({
        visibility: 'DEPARTMENT',
        department: 'CSE',
        user_department: 'ECE',
        assigned_timetable_file_id: 101,
      })
    );
    for (const route of ['download', 'preview']) {
      const res = await fetch(`${baseUrl}/api/timetables/101/${route}`, {
        headers: { 'x-test-user-id': String(ASSIGNED_FACULTY_ID), 'x-test-user-role': 'FACULTY' },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), fileBytes);
    }
  });

  it('denies access when both uploader and requester have null or empty department on DEPARTMENT timetables', async () => {
    await writeFixtureFile();

    for (const emptyDept of [null, '', '   ']) {
      mockFileLookup(
        makeRow({
          visibility: 'DEPARTMENT',
          department: emptyDept,
          user_department: emptyDept,
        })
      );

      const headers = {
        'x-test-user-id': String(OTHER_DEPT_FACULTY_ID),
        'x-test-user-role': 'FACULTY',
      };

      const downloadRes = await fetch(`${baseUrl}/api/timetables/101/download`, { headers });
      assert.equal(downloadRes.status, 403);

      const previewRes = await fetch(`${baseUrl}/api/timetables/101/preview`, { headers });
      assert.equal(previewRes.status, 403);

      mock.restoreAll();
    }
  });

  it('allows cross-department faculty for PUBLIC timetables and denies non-owners for PRIVATE timetables unless assigned', async () => {
    await writeFixtureFile();

    const headers = {
      'x-test-user-id': String(OTHER_DEPT_FACULTY_ID),
      'x-test-user-role': 'FACULTY',
    };

    // PUBLIC -> allowed across departments
    mockFileLookup(makeRow({ visibility: 'PUBLIC', department: 'CSE', user_department: 'ECE' }));
    for (const route of ['download', 'preview']) {
      const res = await fetch(`${baseUrl}/api/timetables/101/${route}`, { headers });
      assert.equal(res.status, 200);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), fileBytes);
    }
    mock.restoreAll();

    // PRIVATE -> denied even to same-department non-owner
    mockFileLookup(makeRow({ visibility: 'PRIVATE', department: 'CSE', user_department: 'CSE' }));
    for (const route of ['download', 'preview']) {
      const res = await fetch(`${baseUrl}/api/timetables/101/${route}`, {
        headers: { 'x-test-user-id': String(SAME_DEPT_FACULTY_ID), 'x-test-user-role': 'FACULTY' },
      });
      assert.equal(res.status, 403);
    }
    mock.restoreAll();

    // PRIVATE -> allowed when explicitly assigned
    mockFileLookup(
      makeRow({
        visibility: 'PRIVATE',
        department: 'CSE',
        user_department: 'ECE',
        assigned_timetable_file_id: 101,
      })
    );
    for (const route of ['download', 'preview']) {
      const res = await fetch(`${baseUrl}/api/timetables/101/${route}`, {
        headers: { 'x-test-user-id': String(ASSIGNED_FACULTY_ID), 'x-test-user-role': 'FACULTY' },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), fileBytes);
    }
  });

  it('rejects invalid visibility values on upload with HTTP 400 and cleans up temp file', async () => {
    let dbCalled = false;
    mock.method(pool, 'execute', async () => {
      dbCalled = true;
      return [{ insertId: 1 }, []];
    });

    for (const badVisibility of ['EVERYONE', 'INTERNAL', '']) {
      const form = new FormData();
      form.append('title', 'Bad Visibility Timetable');
      form.append('year', '2026');
      form.append('visibility', badVisibility);
      form.append('file', new Blob([fileBytes], { type: 'application/pdf' }), 'bad.pdf');

      const res = await fetch(`${baseUrl}/api/timetables/upload`, {
        method: 'POST',
        headers: { 'x-test-user-id': String(UPLOADER_ID), 'x-test-user-role': 'FACULTY' },
        body: form,
      });

      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, /Invalid visibility/i);
    }

    assert.equal(dbCalled, false);
    const remainingTempFiles = await fs.promises.readdir(tempUploadDir);
    assert.equal(remainingTempFiles.length, 0);
  });

  it('accepts valid visibility values (PRIVATE, DEPARTMENT, PUBLIC) on upload', async () => {
    const insertedVisibilities: string[] = [];
    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO timetable_files')) {
        insertedVisibilities.push(params![9]);
        return [{ insertId: 200 + insertedVisibilities.length }, []];
      }
      if (sql.includes('INSERT INTO timetable_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    for (const validVisibility of ['PRIVATE', 'DEPARTMENT', 'PUBLIC']) {
      const form = new FormData();
      form.append('title', `Timetable ${validVisibility}`);
      form.append('year', '2026');
      form.append('visibility', validVisibility);
      form.append('file', new Blob([fileBytes], { type: 'application/pdf' }), `${validVisibility}.pdf`);

      const res = await fetch(`${baseUrl}/api/timetables/upload`, {
        method: 'POST',
        headers: { 'x-test-user-id': String(UPLOADER_ID), 'x-test-user-role': 'FACULTY' },
        body: form,
      });

      assert.equal(res.status, 200);
    }

    assert.deepEqual(insertedVisibilities, ['PRIVATE', 'DEPARTMENT', 'PUBLIC']);
  });
});

import { describe, it, before, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import express, { RequestHandler } from 'express';
import { pool } from '../src/config/database.js';
import { AuthRequest } from '../src/middleware/auth.js';
import {
  uploadFile,
  downloadFile,
  previewFile,
  deleteFile,
} from '../src/controllers/vaultifyController.js';
import {
  uploadTimetable,
  downloadTimetable,
  previewTimetable,
  deleteTimetableFile,
} from '../src/controllers/timetableFileController.js';
import {
  DEFAULT_MAX_UPLOAD_FILE_SIZE,
  createUploadErrorHandler,
  createUploadMiddleware,
  getMaxUploadFileSize,
} from '../src/routes/index.js';
import { fileExists } from '../src/utils/fileUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VAULTIFY_BASE = path.join(__dirname, '../uploads/vaultify');
const TIMETABLE_BASE = path.join(__dirname, '../uploads/timetables');

const TEST_FACULTY_ID = 987654;

const fakeAuth: RequestHandler = (req, _res, next) => {
  (req as AuthRequest).user = {
    id: TEST_FACULTY_ID,
    email: 'faculty@test.edu',
    role: 'FACULTY',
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

describe('Async file controllers and upload limits', () => {
  let tempUploadDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;
  const SMALL_LIMIT = 1024; // 1 KB for testing 413

  before(async () => {
    tempUploadDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'multer-temp-test-'));

    const app = express();
    app.use(express.json());

    const standardUpload = createUploadMiddleware(DEFAULT_MAX_UPLOAD_FILE_SIZE, tempUploadDir);
    const smallLimitUpload = createUploadMiddleware(SMALL_LIMIT, tempUploadDir);

    app.post('/api/vaultify/upload', fakeAuth, standardUpload.single('file'), uploadFile);
    app.get('/api/vaultify/files/:id/download', fakeAuth, downloadFile);
    app.get('/api/vaultify/files/:id/preview', fakeAuth, previewFile);
    app.delete('/api/vaultify/files/:id', fakeAuth, deleteFile);

    app.post('/api/timetables/upload', fakeAuth, standardUpload.single('file'), uploadTimetable);
    app.get('/api/timetables/:id/download', fakeAuth, downloadTimetable);
    app.get('/api/timetables/:id/preview', fakeAuth, previewTimetable);
    app.delete('/api/timetables/:id', fakeAuth, deleteTimetableFile);

    app.post(
      '/api/limited/upload',
      fakeAuth,
      smallLimitUpload.single('file'),
      async (req, res) => {
        if (req.file?.path) {
          await fs.promises.unlink(req.file.path).catch(() => {});
        }
        res.json({ ok: true });
      }
    );

    app.use(createUploadErrorHandler(SMALL_LIMIT));

    const started = await startApp(app);
    baseUrl = started.baseUrl;
    closeServer = started.close;
  });

  afterEach(async () => {
    mock.restoreAll();
    await fs.promises.rm(path.join(VAULTIFY_BASE, TEST_FACULTY_ID.toString()), {
      recursive: true,
      force: true,
    });
    await fs.promises.rm(path.join(TIMETABLE_BASE, TEST_FACULTY_ID.toString()), {
      recursive: true,
      force: true,
    });
  });

  after(async () => {
    await closeServer();
    await fs.promises.rm(tempUploadDir, { recursive: true, force: true });
    await pool.end();
  });

  it('getMaxUploadFileSize parses env values and falls back to 10 MiB default', () => {
    assert.equal(DEFAULT_MAX_UPLOAD_FILE_SIZE, 10 * 1024 * 1024);
    assert.equal(getMaxUploadFileSize(undefined), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize(''), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize('not-a-number'), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize('-100'), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize('0'), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize('20971520'), 20971520);
  });

  it('returns HTTP 413 JSON for oversized uploads and 200 for uploads within limit', async () => {
    const oversizedForm = new FormData();
    oversizedForm.append(
      'file',
      new Blob([Buffer.alloc(SMALL_LIMIT + 128, 0x61)], { type: 'application/pdf' }),
      'too-big.pdf'
    );

    const oversizedRes = await fetch(`${baseUrl}/api/limited/upload`, {
      method: 'POST',
      body: oversizedForm,
    });
    assert.equal(oversizedRes.status, 413);
    const oversizedBody = (await oversizedRes.json()) as {
      error: string;
      code: string;
      maxFileSizeBytes: number;
    };
    assert.equal(oversizedBody.code, 'LIMIT_FILE_SIZE');
    assert.equal(oversizedBody.maxFileSizeBytes, SMALL_LIMIT);

    const okForm = new FormData();
    okForm.append(
      'file',
      new Blob([Buffer.alloc(SMALL_LIMIT - 128, 0x62)], { type: 'application/pdf' }),
      'small.pdf'
    );

    const okRes = await fetch(`${baseUrl}/api/limited/upload`, {
      method: 'POST',
      body: okForm,
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { ok: true });
  });

  it('Vaultify: async upload computes streaming SHA-256, then download, preview, and delete succeed', async () => {
    const fileBytes = Buffer.from('%PDF-1.4\nVaultify test document payload\n');
    const expectedChecksum = crypto.createHash('sha256').update(fileBytes).digest('hex');

    let storedFilename = '';
    let storedChecksum = '';

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO vault_files')) {
        storedFilename = params![4];
        storedChecksum = params![8];
        return [{ insertId: 42 }, []];
      }
      if (sql.includes('INSERT INTO vault_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('FROM vault_files vf')) {
        return [
          [
            {
              id: 42,
              faculty_id: TEST_FACULTY_ID,
              filename: storedFilename,
              original_filename: 'report.pdf',
              mime_type: 'application/pdf',
              visibility: 'PRIVATE',
              uploaded_at: new Date().toISOString(),
              department: 'CSE',
              user_department: 'CSE',
            },
          ],
          [],
        ];
      }
      if (sql.includes('SELECT * FROM vault_files WHERE id = ?')) {
        return [
          [
            {
              id: 42,
              faculty_id: TEST_FACULTY_ID,
              filename: storedFilename,
              uploaded_at: new Date().toISOString(),
            },
          ],
          [],
        ];
      }
      if (sql.includes('DELETE FROM vault_files WHERE id = ?')) {
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    // 1. Upload
    const form = new FormData();
    form.append('title', 'Annual Report');
    form.append('file', new Blob([fileBytes], { type: 'application/pdf' }), 'report.pdf');

    const uploadRes = await fetch(`${baseUrl}/api/vaultify/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(uploadRes.status, 200);
    const uploadJson = (await uploadRes.json()) as { fileId: number; title: string; version: number };
    assert.equal(uploadJson.fileId, 42);
    assert.equal(uploadJson.version, 1);
    assert.equal(storedChecksum, expectedChecksum);

    const year = new Date().getFullYear().toString();
    const expectedPath = path.join(VAULTIFY_BASE, TEST_FACULTY_ID.toString(), year, storedFilename);
    assert.equal(await fileExists(expectedPath), true);

    // 2. Download
    const downloadRes = await fetch(`${baseUrl}/api/vaultify/files/42/download`);
    assert.equal(downloadRes.status, 200);
    assert.equal(
      downloadRes.headers.get('content-disposition'),
      'attachment; filename="report.pdf"'
    );
    assert.deepEqual(Buffer.from(await downloadRes.arrayBuffer()), fileBytes);

    // 3. Preview
    const previewRes = await fetch(`${baseUrl}/api/vaultify/files/42/preview`);
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.headers.get('content-disposition'), 'inline; filename="report.pdf"');
    assert.deepEqual(Buffer.from(await previewRes.arrayBuffer()), fileBytes);

    // 4. Delete
    const deleteRes = await fetch(`${baseUrl}/api/vaultify/files/42`, { method: 'DELETE' });
    assert.equal(deleteRes.status, 200);
    assert.equal(await fileExists(expectedPath), false);

    // 5. Missing file on disk -> 404 on download/preview, 200 on delete (ENOENT ignored)
    const missingDownload = await fetch(`${baseUrl}/api/vaultify/files/42/download`);
    assert.equal(missingDownload.status, 404);
    assert.deepEqual(await missingDownload.json(), { error: 'File not found on disk' });

    const missingPreview = await fetch(`${baseUrl}/api/vaultify/files/42/preview`);
    assert.equal(missingPreview.status, 404);
    assert.deepEqual(await missingPreview.json(), { error: 'File not found on disk' });

    const idempotentDelete = await fetch(`${baseUrl}/api/vaultify/files/42`, { method: 'DELETE' });
    assert.equal(idempotentDelete.status, 200);
  });

  it('Vaultify: cleans up uploaded file if database insertion fails', async () => {
    mock.method(pool, 'execute', async () => {
      throw new Error('DB insert failed');
    });

    const form = new FormData();
    form.append('title', 'Will Fail');
    form.append('file', new Blob(['cleanup test'], { type: 'text/plain' }), 'fail.txt');

    const res = await fetch(`${baseUrl}/api/vaultify/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(res.status, 500);

    const yearDir = path.join(
      VAULTIFY_BASE,
      TEST_FACULTY_ID.toString(),
      new Date().getFullYear().toString()
    );
    const remainingFiles = await fs.promises.readdir(yearDir).catch(() => []);
    assert.equal(remainingFiles.length, 0);
  });

  it('Timetable: async upload, download, preview, delete, and missing-file 404 responses', async () => {
    const fileBytes = Buffer.from('%PDF-1.4\nSemester timetable payload\n');
    let storedFilename = '';

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO timetable_files')) {
        storedFilename = params![2];
        return [{ insertId: 77 }, []];
      }
      if (sql.includes('INSERT INTO timetable_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('FROM timetable_files tf')) {
        return [
          [
            {
              id: 77,
              uploaded_by: TEST_FACULTY_ID,
              stored_filename: storedFilename,
              original_filename: 'fall-2026.pdf',
              mime_type: 'application/pdf',
              visibility: 'PRIVATE',
              year: '2026',
              created_at: new Date().toISOString(),
              department: 'CSE',
            },
          ],
          [],
        ];
      }
      if (sql.includes('SELECT * FROM timetable_files WHERE id = ?')) {
        return [
          [
            {
              id: 77,
              uploaded_by: TEST_FACULTY_ID,
              stored_filename: storedFilename,
              year: '2026',
              created_at: new Date().toISOString(),
            },
          ],
          [],
        ];
      }
      if (sql.includes('UPDATE faculty SET assigned_timetable_file_id = NULL')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('DELETE FROM timetable_files WHERE id = ?')) {
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    // 1. Upload
    const form = new FormData();
    form.append('title', 'Fall 2026 Timetable');
    form.append('year', '2026');
    form.append('file', new Blob([fileBytes], { type: 'application/pdf' }), 'fall-2026.pdf');

    const uploadRes = await fetch(`${baseUrl}/api/timetables/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(uploadRes.status, 200);
    const uploadJson = (await uploadRes.json()) as { fileId: number };
    assert.equal(uploadJson.fileId, 77);

    const expectedPath = path.join(
      TIMETABLE_BASE,
      TEST_FACULTY_ID.toString(),
      '2026',
      storedFilename
    );
    assert.equal(await fileExists(expectedPath), true);

    // 2. Download
    const downloadRes = await fetch(`${baseUrl}/api/timetables/77/download`);
    assert.equal(downloadRes.status, 200);
    assert.equal(
      downloadRes.headers.get('content-disposition'),
      'attachment; filename="fall-2026.pdf"'
    );
    assert.deepEqual(Buffer.from(await downloadRes.arrayBuffer()), fileBytes);

    // 3. Preview
    const previewRes = await fetch(`${baseUrl}/api/timetables/77/preview`);
    assert.equal(previewRes.status, 200);
    assert.equal(
      previewRes.headers.get('content-disposition'),
      'inline; filename="fall-2026.pdf"'
    );
    assert.deepEqual(Buffer.from(await previewRes.arrayBuffer()), fileBytes);

    // 4. Delete
    const deleteRes = await fetch(`${baseUrl}/api/timetables/77`, { method: 'DELETE' });
    assert.equal(deleteRes.status, 200);
    assert.equal(await fileExists(expectedPath), false);

    // 5. Missing file on disk -> 404 on download/preview, 200 on delete
    const missingDownload = await fetch(`${baseUrl}/api/timetables/77/download`);
    assert.equal(missingDownload.status, 404);
    assert.deepEqual(await missingDownload.json(), { error: 'File not found on disk' });

    const missingPreview = await fetch(`${baseUrl}/api/timetables/77/preview`);
    assert.equal(missingPreview.status, 404);
    assert.deepEqual(await missingPreview.json(), { error: 'File not found on disk' });

    const idempotentDelete = await fetch(`${baseUrl}/api/timetables/77`, { method: 'DELETE' });
    assert.equal(idempotentDelete.status, 200);
  });

  it('Timetable: cleans up uploaded file if database insertion fails', async () => {
    mock.method(pool, 'execute', async () => {
      throw new Error('DB insert failed');
    });

    const form = new FormData();
    form.append('title', 'Will Fail');
    form.append('year', '2026');
    form.append('file', new Blob(['%PDF-1.4\ncleanup test'], { type: 'application/pdf' }), 'fail.pdf');

    const res = await fetch(`${baseUrl}/api/timetables/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(res.status, 500);

    const yearDir = path.join(TIMETABLE_BASE, TEST_FACULTY_ID.toString(), '2026');
    const remainingFiles = await fs.promises.readdir(yearDir).catch(() => []);
    assert.equal(remainingFiles.length, 0);
  });

  it('Timetable: rejects path traversal in year with HTTP 400 without creating files or directories outside UPLOAD_BASE', async () => {
    const dbMock = mock.method(pool, 'execute', async () => {
      throw new Error('DB should not be called for invalid year');
    });

    const escapedDir = path.resolve(TIMETABLE_BASE, TEST_FACULTY_ID.toString(), '../../../escaped-canary-dir');
    await fs.promises.rm(escapedDir, { recursive: true, force: true });
    const tempFilesBefore = new Set(await fs.promises.readdir(tempUploadDir));

    try {
      const form = new FormData();
      form.append('title', 'Canary Timetable');
      form.append('year', '../../../escaped-canary-dir');
      form.append(
        'file',
        new Blob(['CANARY_TIMETABLE_TRAVERSAL_TEST'], { type: 'text/plain' }),
        'canary.txt'
      );

      const res = await fetch(`${baseUrl}/api/timetables/upload`, {
        method: 'POST',
        body: form,
      });

      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, /Invalid year/i);
      assert.equal(dbMock.mock.callCount(), 0);
      assert.equal(await fileExists(escapedDir), false);

      // Multer temp file should be cleaned up on validation failure
      const tempFilesAfter = await fs.promises.readdir(tempUploadDir);
      const newlyLeakedTempFiles = tempFilesAfter.filter((name) => !tempFilesBefore.has(name));
      assert.equal(newlyLeakedTempFiles.length, 0);
    } finally {
      await fs.promises.rm(escapedDir, { recursive: true, force: true });
    }
  });

  it('Timetable: rejects invalid, out-of-range, and array year values with HTTP 400 and cleans up temp files', async () => {
    const dbMock = mock.method(pool, 'execute', async () => {
      throw new Error('DB should not be called for invalid year');
    });

    const tempFilesBefore = new Set(await fs.promises.readdir(tempUploadDir));
    const invalidCases: Array<string[]> = [
      ['1999'],
      ['2101'],
      ['not-a-year'],
      ['2026/../2025'],
      ['2026', '../../../evil'],
    ];

    for (const yearValues of invalidCases) {
      const form = new FormData();
      form.append('title', 'Invalid Year Timetable');
      for (const value of yearValues) {
        form.append('year', value);
      }
      form.append(
        'file',
        new Blob(['invalid year payload'], { type: 'application/pdf' }),
        'invalid.pdf'
      );

      const res = await fetch(`${baseUrl}/api/timetables/upload`, {
        method: 'POST',
        body: form,
      });

      assert.equal(res.status, 400, `Expected 400 for year=${JSON.stringify(yearValues)}`);
      const tempFilesAfter = await fs.promises.readdir(tempUploadDir);
      const newlyLeakedTempFiles = tempFilesAfter.filter((name) => !tempFilesBefore.has(name));
      assert.equal(newlyLeakedTempFiles.length, 0);
    }

    assert.equal(dbMock.mock.callCount(), 0);
  });

  it('Timetable: accepts omitted or blank year, storing under current year and inserting NULL', async () => {
    let insertedYear: unknown = 'UNSET';
    let storedFilename = '';

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO timetable_files')) {
        storedFilename = params![2];
        insertedYear = params![7];
        return [{ insertId: 88 }, []];
      }
      if (sql.includes('INSERT INTO timetable_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const form = new FormData();
    form.append('title', 'Default Year Timetable');
    form.append('year', '   ');
    form.append('file', new Blob(['%PDF-1.4\ndefault year'], { type: 'application/pdf' }), 'default.pdf');

    const res = await fetch(`${baseUrl}/api/timetables/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(res.status, 200);
    assert.equal(insertedYear, null);

    const expectedPath = path.join(
      TIMETABLE_BASE,
      TEST_FACULTY_ID.toString(),
      new Date().getFullYear().toString(),
      storedFilename
    );
    assert.equal(await fileExists(expectedPath), true);
  });

  it('Timetable: download, preview, and delete reject stored path traversal without reading or deleting outside files', async () => {
    const outsideCanary = path.resolve(TIMETABLE_BASE, '..', 'canary-outside-timetable.pdf');
    await fs.promises.writeFile(outsideCanary, '%PDF-1.4\nSECRET_OUTSIDE_FILE');

    mock.method(pool, 'execute', async (sql: string) => {
      if (sql.includes('FROM timetable_files tf')) {
        return [
          [
            {
              id: 99,
              uploaded_by: TEST_FACULTY_ID,
              stored_filename: '../../../canary-outside-timetable.pdf',
              original_filename: 'evil.pdf',
              mime_type: 'application/pdf',
              visibility: 'PRIVATE',
              year: 2026,
              created_at: new Date().toISOString(),
              department: 'CSE',
            },
          ],
          [],
        ];
      }
      if (sql.includes('SELECT * FROM timetable_files WHERE id = ?')) {
        return [
          [
            {
              id: 99,
              uploaded_by: TEST_FACULTY_ID,
              stored_filename: '../../../canary-outside-timetable.pdf',
              year: 2026,
              created_at: new Date().toISOString(),
            },
          ],
          [],
        ];
      }
      throw new Error(`Unexpected SQL after path containment failure: ${sql}`);
    });

    try {
      const downloadRes = await fetch(`${baseUrl}/api/timetables/99/download`);
      assert.equal(downloadRes.status, 400);
      assert.deepEqual(await downloadRes.json(), { error: 'Invalid file path' });

      const previewRes = await fetch(`${baseUrl}/api/timetables/99/preview`);
      assert.equal(previewRes.status, 400);
      assert.deepEqual(await previewRes.json(), { error: 'Invalid file path' });

      const deleteRes = await fetch(`${baseUrl}/api/timetables/99`, { method: 'DELETE' });
      assert.equal(deleteRes.status, 400);
      assert.deepEqual(await deleteRes.json(), { error: 'Invalid file path' });

      // Outside file must remain untouched
      assert.equal(await fileExists(outsideCanary), true);
    } finally {
      await fs.promises.rm(outsideCanary, { force: true });
    }
  });

  it('Vaultify: download, preview, and delete reject stored path traversal without reading or deleting outside files', async () => {
    const outsideCanary = path.resolve(VAULTIFY_BASE, '..', 'canary-outside-vaultify.pdf');
    await fs.promises.writeFile(outsideCanary, '%PDF-1.4\nSECRET_VAULT_OUTSIDE_FILE');

    mock.method(pool, 'execute', async (sql: string) => {
      if (sql.includes('FROM vault_files vf')) {
        return [
          [
            {
              id: 100,
              faculty_id: TEST_FACULTY_ID,
              filename: '../../../canary-outside-vaultify.pdf',
              original_filename: 'evil.pdf',
              mime_type: 'application/pdf',
              visibility: 'PRIVATE',
              uploaded_at: new Date().toISOString(),
              department: 'CSE',
              user_department: 'CSE',
            },
          ],
          [],
        ];
      }
      if (sql.includes('SELECT * FROM vault_files WHERE id = ?')) {
        return [
          [
            {
              id: 100,
              faculty_id: TEST_FACULTY_ID,
              filename: '../../../canary-outside-vaultify.pdf',
              uploaded_at: new Date().toISOString(),
            },
          ],
          [],
        ];
      }
      throw new Error(`Unexpected SQL after path containment failure: ${sql}`);
    });

    try {
      const downloadRes = await fetch(`${baseUrl}/api/vaultify/files/100/download`);
      assert.equal(downloadRes.status, 400);
      assert.deepEqual(await downloadRes.json(), { error: 'Invalid file path' });

      const previewRes = await fetch(`${baseUrl}/api/vaultify/files/100/preview`);
      assert.equal(previewRes.status, 400);
      assert.deepEqual(await previewRes.json(), { error: 'Invalid file path' });

      const deleteRes = await fetch(`${baseUrl}/api/vaultify/files/100`, { method: 'DELETE' });
      assert.equal(deleteRes.status, 400);
      assert.deepEqual(await deleteRes.json(), { error: 'Invalid file path' });

      assert.equal(await fileExists(outsideCanary), true);
    } finally {
      await fs.promises.rm(outsideCanary, { force: true });
    }
  });
});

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

  it('rejects disallowed file extensions and MIME types (.html, .svg, .js, .exe) on both endpoints without writing files', async () => {
    const disallowedCases = [
      {
        filename: 'inert-marker.html',
        mime: 'text/html',
        bytes: Buffer.from('<!doctype html><p>inert upload verification marker</p>\n', 'utf8'),
      },
      {
        filename: 'vector.svg',
        mime: 'image/svg+xml',
        bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8'),
      },
      {
        filename: 'payload.js',
        mime: 'application/javascript',
        bytes: Buffer.from('console.log("inert");\n', 'utf8'),
      },
      {
        filename: 'binary.exe',
        mime: 'application/octet-stream',
        bytes: Buffer.from([0x4d, 0x5a, 0x90, 0x00]),
      },
    ];

    for (const endpoint of ['/api/vaultify/upload', '/api/timetables/upload']) {
      for (const testCase of disallowedCases) {
        const form = new FormData();
        form.append('title', `Disallowed ${testCase.filename}`);
        form.append(
          'file',
          new Blob([testCase.bytes], { type: testCase.mime }),
          testCase.filename
        );

        const res = await fetch(`${baseUrl}${endpoint}`, {
          method: 'POST',
          body: form,
        });
        assert.equal(res.status, 415, `${endpoint} should reject ${testCase.filename} with 415`);
        const body = (await res.json()) as { error: string; code: string };
        assert.equal(body.code, 'UNSUPPORTED_FILE_TYPE');
      }
    }

    const tempFiles = await fs.promises.readdir(tempUploadDir);
    assert.equal(tempFiles.length, 0, 'temp upload directory should remain empty');
    assert.equal(await fileExists(path.join(VAULTIFY_BASE, TEST_FACULTY_ID.toString())), false);
    assert.equal(await fileExists(path.join(TIMETABLE_BASE, TEST_FACULTY_ID.toString())), false);
  });

  it('rejects spoofed magic bytes (HTML disguised as .pdf or .txt) with HTTP 415 and cleans up temp files', async () => {
    const htmlBytes = Buffer.from('<!doctype html><p>spoofed payload</p>\n', 'utf8');

    for (const endpoint of ['/api/vaultify/upload', '/api/timetables/upload']) {
      const spoofedPdf = new FormData();
      spoofedPdf.append('title', 'Spoofed PDF');
      spoofedPdf.append('file', new Blob([htmlBytes], { type: 'application/pdf' }), 'spoofed.pdf');

      const pdfRes = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        body: spoofedPdf,
      });
      assert.equal(pdfRes.status, 415);
      const pdfBody = (await pdfRes.json()) as { error: string; code: string };
      assert.equal(pdfBody.code, 'INVALID_FILE_SIGNATURE');

      const spoofedTxt = new FormData();
      spoofedTxt.append('title', 'Spoofed TXT');
      spoofedTxt.append('file', new Blob([htmlBytes], { type: 'text/plain' }), 'spoofed.txt');

      const txtRes = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        body: spoofedTxt,
      });
      assert.equal(txtRes.status, 415);
      const txtBody = (await txtRes.json()) as { error: string; code: string };
      assert.equal(txtBody.code, 'INVALID_FILE_SIGNATURE');
    }

    const tempFiles = await fs.promises.readdir(tempUploadDir);
    assert.equal(tempFiles.length, 0, 'temp files must be unlinked after magic-byte rejection');
    assert.equal(await fileExists(path.join(VAULTIFY_BASE, TEST_FACULTY_ID.toString())), false);
    assert.equal(await fileExists(path.join(TIMETABLE_BASE, TEST_FACULTY_ID.toString())), false);
  });

  it('rejects oversized 15 MiB uploads with 413 (allowed type) or 415 (disallowed .bin) and leaves no files on disk', async () => {
    const largePdfPayload = Buffer.concat([
      Buffer.from('%PDF-1.4\n'),
      Buffer.alloc(15 * 1024 * 1024, 0x41),
    ]);

    for (const endpoint of ['/api/vaultify/upload', '/api/timetables/upload']) {
      const form = new FormData();
      form.append('title', 'Oversized PDF');
      form.append('file', new Blob([largePdfPayload], { type: 'application/pdf' }), 'oversized.pdf');

      const res = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        body: form,
      });
      assert.equal(res.status, 413, `${endpoint} should reject 15 MiB PDF with 413`);
      const body = (await res.json()) as { error: string; code: string };
      assert.equal(body.code, 'LIMIT_FILE_SIZE');
    }

    const largeBinForm = new FormData();
    largeBinForm.append('title', 'Inert Large File Check');
    largeBinForm.append(
      'file',
      new Blob([Buffer.alloc(15 * 1024 * 1024, 0x41)], { type: 'application/octet-stream' }),
      'inert-large.bin'
    );
    const largeBinRes = await fetch(`${baseUrl}/api/vaultify/upload`, {
      method: 'POST',
      body: largeBinForm,
    });
    assert.equal(largeBinRes.status, 415);

    const tempFiles = await fs.promises.readdir(tempUploadDir);
    assert.equal(tempFiles.length, 0, 'temp upload directory should have no partial files');
    assert.equal(await fileExists(path.join(VAULTIFY_BASE, TEST_FACULTY_ID.toString())), false);
    assert.equal(await fileExists(path.join(TIMETABLE_BASE, TEST_FACULTY_ID.toString())), false);
  });

  it('accepts valid PNG with uppercase extension and normalizes stored extension from allowlist', async () => {
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const expectedChecksum = crypto.createHash('sha256').update(pngBytes).digest('hex');

    let storedFilename = '';
    let storedMimeType = '';
    let storedChecksum = '';

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO vault_files')) {
        storedFilename = params![4];
        storedMimeType = params![7];
        storedChecksum = params![8];
        return [{ insertId: 99 }, []];
      }
      if (sql.includes('INSERT INTO vault_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const form = new FormData();
    form.append('title', 'Diagram');
    form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'DIAGRAM.PNG');

    const res = await fetch(`${baseUrl}/api/vaultify/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(res.status, 200);
    assert.equal(path.extname(storedFilename), '.png');
    assert.equal(storedMimeType, 'image/png');
    assert.equal(storedChecksum, expectedChecksum);
  });
});

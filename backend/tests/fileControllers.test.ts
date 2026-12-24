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

    const standardUpload = createUploadMiddleware(5 * 1024 * 1024, tempUploadDir);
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
      (_req, res) => {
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

  it('getMaxUploadFileSize parses env values and falls back to 25 MB default', () => {
    assert.equal(getMaxUploadFileSize(undefined), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize(''), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize('not-a-number'), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize('-100'), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize('0'), DEFAULT_MAX_UPLOAD_FILE_SIZE);
    assert.equal(getMaxUploadFileSize('10485760'), 10485760);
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
    form.append('file', new Blob(['cleanup test'], { type: 'application/pdf' }), 'fail.pdf');

    const res = await fetch(`${baseUrl}/api/timetables/upload`, {
      method: 'POST',
      body: form,
    });
    assert.equal(res.status, 500);

    const yearDir = path.join(TIMETABLE_BASE, TEST_FACULTY_ID.toString(), '2026');
    const remainingFiles = await fs.promises.readdir(yearDir).catch(() => []);
    assert.equal(remainingFiles.length, 0);
  });

  it('Vaultify: rejects inline SVG preview (415), forces octet-stream + nosniff on download, and sanitizes crafted filename', async () => {
    const svgBytes = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'
    );
    const boundary = '----VaultifySvgBoundary7MA4YWxkTrZu0gW';
    const rawMultipart = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="title"\r\n\r\n` +
          `Crafted SVG\r\n` +
          `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="file"; filename*=UTF-8''diagram%22%3B%20filename%2A%3D%22injected.svg\r\n` +
          `Content-Type: image/svg+xml\r\n\r\n`
      ),
      svgBytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    let storedFilename = '';
    let storedOriginalFilename = '';
    let storedMimeType = '';

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO vault_files')) {
        storedFilename = params![4];
        storedOriginalFilename = params![5];
        storedMimeType = params![7];
        return [{ insertId: 101 }, []];
      }
      if (sql.includes('INSERT INTO vault_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('FROM vault_files vf')) {
        return [
          [
            {
              id: 101,
              faculty_id: TEST_FACULTY_ID,
              filename: storedFilename,
              // Even if a legacy DB row still had raw unsanitized values, headers must stay safe
              original_filename: 'diagram"; filename*="injected.svg',
              mime_type: 'image/svg+xml',
              visibility: 'PRIVATE',
              uploaded_at: new Date().toISOString(),
              department: 'CSE',
              user_department: 'CSE',
            },
          ],
          [],
        ];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const uploadRes = await fetch(`${baseUrl}/api/vaultify/upload`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: rawMultipart,
    });
    assert.equal(uploadRes.status, 200);
    assert.equal(storedMimeType, 'application/octet-stream');
    assert.equal(storedOriginalFilename.includes('"'), false);
    assert.equal(storedOriginalFilename.includes(';'), false);

    // Preview must reject SVG with 415
    const previewRes = await fetch(`${baseUrl}/api/vaultify/files/101/preview`);
    assert.equal(previewRes.status, 415);
    assert.notEqual(previewRes.headers.get('content-type')?.includes('image/svg+xml'), true);

    // Download must force application/octet-stream, nosniff, and sanitized Content-Disposition
    const downloadRes = await fetch(`${baseUrl}/api/vaultify/files/101/download`);
    assert.equal(downloadRes.status, 200);
    assert.equal(downloadRes.headers.get('content-type'), 'application/octet-stream');
    assert.equal(downloadRes.headers.get('x-content-type-options'), 'nosniff');
    const disposition = downloadRes.headers.get('content-disposition') || '';
    assert.equal(disposition.includes('; filename*='), false);
    assert.match(disposition, /^attachment; filename="[^"]+"$/);
    assert.deepEqual(Buffer.from(await downloadRes.arrayBuffer()), svgBytes);
  });

  it('Timetable: rejects inline SVG preview (415), forces octet-stream + nosniff on download, and sanitizes crafted filename', async () => {
    const svgBytes = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'
    );
    const boundary = '----TimetableSvgBoundary7MA4YWxkTrZu0gW';
    const rawMultipart = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="title"\r\n\r\n` +
          `Crafted Timetable SVG\r\n` +
          `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="year"\r\n\r\n` +
          `2026\r\n` +
          `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="file"; filename*=UTF-8''diagram%22%3B%20filename%2A%3D%22injected.svg\r\n` +
          `Content-Type: image/svg+xml\r\n\r\n`
      ),
      svgBytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    let storedFilename = '';
    let storedOriginalFilename = '';
    let storedMimeType = '';

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO timetable_files')) {
        storedOriginalFilename = params![1];
        storedFilename = params![2];
        storedMimeType = params![4];
        return [{ insertId: 202 }, []];
      }
      if (sql.includes('INSERT INTO timetable_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('FROM timetable_files tf')) {
        return [
          [
            {
              id: 202,
              uploaded_by: TEST_FACULTY_ID,
              stored_filename: storedFilename,
              original_filename: 'diagram"; filename*="injected.svg',
              mime_type: 'image/svg+xml',
              visibility: 'PRIVATE',
              year: '2026',
              created_at: new Date().toISOString(),
              department: 'CSE',
            },
          ],
          [],
        ];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const uploadRes = await fetch(`${baseUrl}/api/timetables/upload`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: rawMultipart,
    });
    assert.equal(uploadRes.status, 200);
    assert.equal(storedMimeType, 'application/octet-stream');
    assert.equal(storedOriginalFilename.includes('"'), false);
    assert.equal(storedOriginalFilename.includes(';'), false);

    // Preview must reject SVG with 415
    const previewRes = await fetch(`${baseUrl}/api/timetables/202/preview`);
    assert.equal(previewRes.status, 415);
    assert.notEqual(previewRes.headers.get('content-type')?.includes('image/svg+xml'), true);

    // Download must force application/octet-stream, nosniff, and sanitized Content-Disposition
    const downloadRes = await fetch(`${baseUrl}/api/timetables/202/download`);
    assert.equal(downloadRes.status, 200);
    assert.equal(downloadRes.headers.get('content-type'), 'application/octet-stream');
    assert.equal(downloadRes.headers.get('x-content-type-options'), 'nosniff');
    const disposition = downloadRes.headers.get('content-disposition') || '';
    assert.equal(disposition.includes('; filename*='), false);
    assert.match(disposition, /^attachment; filename="[^"]+"$/);
    assert.deepEqual(Buffer.from(await downloadRes.arrayBuffer()), svgBytes);
  });

  it('Vaultify & Timetable: valid PNG preview includes nosniff, sandbox CSP, and sanitized Content-Disposition; spoofed PNG is rejected', async () => {
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const spoofedSvgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');

    let storedPng = '';
    let storedSpoofed = '';

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO vault_files')) {
        if (params![2] === 'Valid PNG') {
          storedPng = params![4];
          return [{ insertId: 301 }, []];
        }
        storedSpoofed = params![4];
        return [{ insertId: 302 }, []];
      }
      if (sql.includes('INSERT INTO vault_access_logs')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('FROM vault_files vf')) {
        const id = Number(params![1]);
        if (id === 301) {
          return [
            [
              {
                id: 301,
                faculty_id: TEST_FACULTY_ID,
                filename: storedPng,
                original_filename: 'diagram"; filename*="injected.png',
                mime_type: 'image/png',
                visibility: 'PRIVATE',
                uploaded_at: new Date().toISOString(),
                department: 'CSE',
                user_department: 'CSE',
              },
            ],
            [],
          ];
        }
        return [
          [
            {
              id: 302,
              faculty_id: TEST_FACULTY_ID,
              filename: storedSpoofed,
              original_filename: 'spoofed.png',
              mime_type: 'image/png',
              visibility: 'PRIVATE',
              uploaded_at: new Date().toISOString(),
              department: 'CSE',
              user_department: 'CSE',
            },
          ],
          [],
        ];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const validForm = new FormData();
    validForm.append('title', 'Valid PNG');
    validForm.append('file', new Blob([pngBytes], { type: 'image/png' }), 'valid.png');
    const validUpload = await fetch(`${baseUrl}/api/vaultify/upload`, {
      method: 'POST',
      body: validForm,
    });
    assert.equal(validUpload.status, 200);

    const previewRes = await fetch(`${baseUrl}/api/vaultify/files/301/preview`);
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.headers.get('content-type'), 'image/png');
    assert.equal(previewRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(previewRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    const previewDisposition = previewRes.headers.get('content-disposition') || '';
    assert.equal(previewDisposition.includes('; filename*='), false);
    assert.match(previewDisposition, /^inline; filename="[^"]+"$/);
    assert.deepEqual(Buffer.from(await previewRes.arrayBuffer()), pngBytes);

    // Upload SVG bytes disguised as image/png -> preview must reject with 415
    const spoofForm = new FormData();
    spoofForm.append('title', 'Spoofed PNG');
    spoofForm.append('file', new Blob([spoofedSvgBytes], { type: 'image/png' }), 'spoofed.png');
    const spoofUpload = await fetch(`${baseUrl}/api/vaultify/upload`, {
      method: 'POST',
      body: spoofForm,
    });
    assert.equal(spoofUpload.status, 200);

    const spoofPreview = await fetch(`${baseUrl}/api/vaultify/files/302/preview`);
    assert.equal(spoofPreview.status, 415);
  });

  it('Authorization checks run before reading files from disk on preview and download', async () => {
    mock.method(pool, 'execute', async (sql: string) => {
      if (sql.includes('FROM vault_files vf')) {
        return [
          [
            {
              id: 999,
              faculty_id: TEST_FACULTY_ID + 1,
              filename: 'non-existent.pdf',
              original_filename: 'secret.pdf',
              mime_type: 'application/pdf',
              visibility: 'PRIVATE',
              uploaded_at: new Date().toISOString(),
              department: 'ECE',
              user_department: 'CSE',
            },
          ],
          [],
        ];
      }
      if (sql.includes('FROM timetable_files tf')) {
        return [
          [
            {
              id: 999,
              uploaded_by: TEST_FACULTY_ID + 1,
              stored_filename: 'non-existent.pdf',
              original_filename: 'secret.pdf',
              mime_type: 'application/pdf',
              visibility: 'PRIVATE',
              year: '2026',
              created_at: new Date().toISOString(),
              department: 'ECE',
            },
          ],
          [],
        ];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const vPreview = await fetch(`${baseUrl}/api/vaultify/files/999/preview`);
    assert.equal(vPreview.status, 403);
    const vDownload = await fetch(`${baseUrl}/api/vaultify/files/999/download`);
    assert.equal(vDownload.status, 403);

    const tPreview = await fetch(`${baseUrl}/api/timetables/999/preview`);
    assert.equal(tPreview.status, 403);
    const tDownload = await fetch(`${baseUrl}/api/timetables/999/download`);
    assert.equal(tDownload.status, 403);
  });
});

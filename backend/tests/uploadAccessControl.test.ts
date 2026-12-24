import { describe, it, before, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/server.js';
import { pool } from '../src/config/database.js';
import { clearAuthStatusCache } from '../src/middleware/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPLOADS_ROOT = path.join(__dirname, '../uploads');
const OWNER_ID = 987651;
const OTHER_USER_ID = 987652;
const TEST_JWT_SECRET = 'test-upload-access-control-secret';

const VAULT_CANARY_FILENAME = 'canary_vault_v1.pdf';
const VAULT_CANARY_CONTENT = '%PDF-1.4\nCONFIDENTIAL_VAULT_CANARY_PAYLOAD\n';

const TIMETABLE_CANARY_FILENAME = 'canary_tt_v1.pdf';
const TIMETABLE_CANARY_CONTENT = '%PDF-1.4\nCONFIDENTIAL_TIMETABLE_CANARY_PAYLOAD\n';

const TEMP_CANARY_FILENAME = 'canary_temp_upload.txt';
const TEMP_CANARY_CONTENT = 'CONFIDENTIAL_TEMP_UPLOAD_CANARY';

const signToken = (user: { id: number; email: string; role: string }) =>
  jwt.sign(user, TEST_JWT_SECRET, { expiresIn: '1h' });

describe('Private uploads are not statically served and API routes enforce access control', () => {
  let baseUrl: string;
  let closeServer: () => Promise<void>;
  let originalJwtSecret: string | undefined;
  let originalConsoleLog: typeof console.log;

  const vaultCanaryDir = path.join(UPLOADS_ROOT, 'vaultify', OWNER_ID.toString(), '2026');
  const vaultCanaryPath = path.join(vaultCanaryDir, VAULT_CANARY_FILENAME);

  const ttCanaryDir = path.join(UPLOADS_ROOT, 'timetables', OWNER_ID.toString(), '2026');
  const ttCanaryPath = path.join(ttCanaryDir, TIMETABLE_CANARY_FILENAME);

  const tempCanaryDir = path.join(UPLOADS_ROOT, 'temp');
  const tempCanaryPath = path.join(tempCanaryDir, TEMP_CANARY_FILENAME);

  before(async () => {
    originalJwtSecret = process.env.JWT_SECRET;
    originalConsoleLog = console.log;
    console.log = () => {};
    process.env.JWT_SECRET = TEST_JWT_SECRET;

    await fs.promises.mkdir(vaultCanaryDir, { recursive: true });
    await fs.promises.mkdir(ttCanaryDir, { recursive: true });
    await fs.promises.mkdir(tempCanaryDir, { recursive: true });

    await fs.promises.writeFile(vaultCanaryPath, VAULT_CANARY_CONTENT, 'utf8');
    await fs.promises.writeFile(ttCanaryPath, TIMETABLE_CANARY_CONTENT, 'utf8');
    await fs.promises.writeFile(tempCanaryPath, TEMP_CANARY_CONTENT, 'utf8');

    const app = createApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address === 'object');
    baseUrl = `http://127.0.0.1:${address.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
  });

  afterEach(() => {
    mock.restoreAll();
    clearAuthStatusCache();
  });

  after(async () => {
    console.log = originalConsoleLog;
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
    await closeServer();
    await fs.promises.rm(path.join(UPLOADS_ROOT, 'vaultify', OWNER_ID.toString()), {
      recursive: true,
      force: true,
    });
    await fs.promises.rm(path.join(UPLOADS_ROOT, 'timetables', OWNER_ID.toString()), {
      recursive: true,
      force: true,
    });
    await fs.promises.rm(tempCanaryPath, { force: true });
    await pool.end();
  });

  it('returns HTTP 404 and no canary content for direct GET /uploads/* requests', async () => {
    const paths = [
      `/uploads/vaultify/${OWNER_ID}/2026/${VAULT_CANARY_FILENAME}`,
      `/uploads/timetables/${OWNER_ID}/2026/${TIMETABLE_CANARY_FILENAME}`,
      `/uploads/temp/${TEMP_CANARY_FILENAME}`,
      '/uploads/',
    ];

    for (const reqPath of paths) {
      const res = await fetch(`${baseUrl}${reqPath}`);
      const body = await res.text();
      assert.equal(res.status, 404, `Expected 404 for ${reqPath}, got ${res.status}`);
      assert.equal(body.includes('CONFIDENTIAL_'), false, `Leaked canary content for ${reqPath}`);
    }
  });

  it('returns HTTP 401 for unauthenticated requests to Vaultify and Timetable download/preview endpoints', async () => {
    const endpoints = [
      '/api/vaultify/files/101/download',
      '/api/vaultify/files/101/preview',
      '/api/timetables/202/download',
      '/api/timetables/202/preview',
    ];

    for (const endpoint of endpoints) {
      const res = await fetch(`${baseUrl}${endpoint}`);
      assert.equal(res.status, 401, `Expected 401 for ${endpoint}, got ${res.status}`);
    }
  });

  it('enforces authorization and audit logging on Vaultify download and preview endpoints', async () => {
    const loggedActions: Array<{ action: string; performedBy: number }> = [];

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('SELECT id, active, deleted, approved FROM faculty WHERE id = ?')) {
        return [[{ id: params![0], active: 1, deleted: 0, approved: 1 }], []];
      }
      if (sql.includes('FROM vault_files vf')) {
        return [
          [
            {
              id: 101,
              faculty_id: OWNER_ID,
              filename: VAULT_CANARY_FILENAME,
              original_filename: 'canary_vault.pdf',
              mime_type: 'application/pdf',
              visibility: 'PRIVATE',
              uploaded_at: '2026-06-15T00:00:00.000Z',
              department: 'CSE',
              user_department: 'ECE',
            },
          ],
          [],
        ];
      }
      if (sql.includes('INSERT INTO vault_access_logs')) {
        const action = sql.includes("'DOWNLOAD'") ? 'DOWNLOAD' : 'VIEW';
        loggedActions.push({ action, performedBy: params![1] });
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const otherToken = signToken({ id: OTHER_USER_ID, email: 'other@test.edu', role: 'FACULTY' });
    const ownerToken = signToken({ id: OWNER_ID, email: 'owner@test.edu', role: 'FACULTY' });

    // Non-owner cannot download or preview PRIVATE file
    const forbiddenDownload = await fetch(`${baseUrl}/api/vaultify/files/101/download`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    assert.equal(forbiddenDownload.status, 403);
    assert.equal((await forbiddenDownload.text()).includes('CONFIDENTIAL_'), false);

    const forbiddenPreview = await fetch(`${baseUrl}/api/vaultify/files/101/preview`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    assert.equal(forbiddenPreview.status, 403);
    assert.equal((await forbiddenPreview.text()).includes('CONFIDENTIAL_'), false);
    assert.equal(loggedActions.length, 0);

    // Authorized owner can download and preview, and both actions are audit-logged
    const ownerDownload = await fetch(`${baseUrl}/api/vaultify/files/101/download`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerDownload.status, 200);
    assert.equal(await ownerDownload.text(), VAULT_CANARY_CONTENT);

    const ownerPreview = await fetch(`${baseUrl}/api/vaultify/files/101/preview`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerPreview.status, 200);
    assert.equal(await ownerPreview.text(), VAULT_CANARY_CONTENT);

    assert.deepEqual(loggedActions, [
      { action: 'DOWNLOAD', performedBy: OWNER_ID },
      { action: 'VIEW', performedBy: OWNER_ID },
    ]);
  });

  it('enforces authorization and audit logging on Timetable download and preview endpoints', async () => {
    const loggedActions: Array<{ action: string; performedBy: number }> = [];

    mock.method(pool, 'execute', async (sql: string, params?: any[]) => {
      if (sql.includes('SELECT id, active, deleted, approved FROM faculty WHERE id = ?')) {
        return [[{ id: params![0], active: 1, deleted: 0, approved: 1 }], []];
      }
      if (sql.includes('FROM timetable_files tf')) {
        return [
          [
            {
              id: 202,
              uploaded_by: OWNER_ID,
              stored_filename: TIMETABLE_CANARY_FILENAME,
              original_filename: 'canary_tt.pdf',
              mime_type: 'application/pdf',
              visibility: 'PRIVATE',
              year: '2026',
              created_at: '2026-06-15T00:00:00.000Z',
              department: 'CSE',
            },
          ],
          [],
        ];
      }
      if (sql.includes('INSERT INTO timetable_access_logs')) {
        const action = sql.includes("'DOWNLOAD'") ? 'DOWNLOAD' : 'VIEW';
        loggedActions.push({ action, performedBy: params![1] });
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const otherToken = signToken({ id: OTHER_USER_ID, email: 'other@test.edu', role: 'FACULTY' });
    const ownerToken = signToken({ id: OWNER_ID, email: 'owner@test.edu', role: 'FACULTY' });

    // Non-owner cannot download or preview PRIVATE timetable
    const forbiddenDownload = await fetch(`${baseUrl}/api/timetables/202/download`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    assert.equal(forbiddenDownload.status, 403);
    assert.equal((await forbiddenDownload.text()).includes('CONFIDENTIAL_'), false);

    const forbiddenPreview = await fetch(`${baseUrl}/api/timetables/202/preview`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    assert.equal(forbiddenPreview.status, 403);
    assert.equal((await forbiddenPreview.text()).includes('CONFIDENTIAL_'), false);
    assert.equal(loggedActions.length, 0);

    // Authorized owner can download and preview, and both actions are audit-logged
    const ownerDownload = await fetch(`${baseUrl}/api/timetables/202/download`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerDownload.status, 200);
    assert.equal(await ownerDownload.text(), TIMETABLE_CANARY_CONTENT);

    const ownerPreview = await fetch(`${baseUrl}/api/timetables/202/preview`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerPreview.status, 200);
    assert.equal(await ownerPreview.text(), TIMETABLE_CANARY_CONTENT);

    assert.deepEqual(loggedActions, [
      { action: 'DOWNLOAD', performedBy: OWNER_ID },
      { action: 'VIEW', performedBy: OWNER_ID },
    ]);
  });
});

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import http from 'http';
import {
  computeFileSha256,
  fileExists,
  streamFileToResponse,
  unlinkIfExists,
} from '../src/utils/fileUtils.js';

describe('fileUtils', () => {
  let tmpDir: string;

  before(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'file-utils-test-'));
  });

  after(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it('computeFileSha256 matches synchronous SHA-256 hex digest for small and multi-chunk files', async () => {
    const smallPath = path.join(tmpDir, 'small.txt');
    const smallData = Buffer.from('hello vaultify streaming checksum');
    await fs.promises.writeFile(smallPath, smallData);

    const expectedSmall = crypto.createHash('sha256').update(smallData).digest('hex');
    const actualSmall = await computeFileSha256(smallPath);
    assert.equal(actualSmall, expectedSmall);
    assert.match(actualSmall, /^[0-9a-f]{64}$/);

    // Multi-chunk (~1.5 MB)
    const largePath = path.join(tmpDir, 'large.bin');
    const largeData = crypto.randomBytes(1536 * 1024);
    await fs.promises.writeFile(largePath, largeData);

    const expectedLarge = crypto.createHash('sha256').update(largeData).digest('hex');
    const actualLarge = await computeFileSha256(largePath);
    assert.equal(actualLarge, expectedLarge);
  });

  it('fileExists returns true for existing files and false for missing files', async () => {
    const existingPath = path.join(tmpDir, 'exists.txt');
    await fs.promises.writeFile(existingPath, 'ok');

    assert.equal(await fileExists(existingPath), true);
    assert.equal(await fileExists(path.join(tmpDir, 'does-not-exist.txt')), false);
  });

  it('unlinkIfExists removes existing files and ignores ENOENT', async () => {
    const targetPath = path.join(tmpDir, 'to-delete.txt');
    await fs.promises.writeFile(targetPath, 'bye');

    await unlinkIfExists(targetPath);
    assert.equal(await fileExists(targetPath), false);

    // Calling again should not throw
    await assert.doesNotReject(() => unlinkIfExists(targetPath));
  });

  it('streamFileToResponse streams file bytes and handles missing-file stream errors gracefully', async () => {
    const goodPath = path.join(tmpDir, 'stream-good.txt');
    const content = 'streamed response payload';
    await fs.promises.writeFile(goodPath, content);

    const missingPath = path.join(tmpDir, 'stream-missing.txt');

    const app = express();
    app.get('/good', (_req, res) => {
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Content-Disposition', 'attachment; filename="stream-good.txt"');
      streamFileToResponse(goodPath, res);
    });
    app.get('/missing', (_req, res) => {
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Content-Disposition', 'attachment; filename="stream-missing.txt"');
      streamFileToResponse(missingPath, res);
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const goodRes = await fetch(`${baseUrl}/good`);
      assert.equal(goodRes.status, 200);
      assert.equal(await goodRes.text(), content);

      const missingRes = await fetch(`${baseUrl}/missing`);
      assert.equal(missingRes.status, 404);
      const body = (await missingRes.json()) as { error: string };
      assert.equal(body.error, 'File not found on disk');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

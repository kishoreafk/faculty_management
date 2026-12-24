import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  FALLBACK_BINARY_MIME_TYPE,
  buildContentDisposition,
  detectMimeTypeFromBuffer,
  detectMimeTypeFromFile,
  isDisallowedInlineMimeType,
  isSafeInlineMimeType,
  resolveDownloadMimeType,
  resolvePreviewMimeType,
  resolveUploadedMimeType,
  sanitizeFilename,
} from '../src/utils/fileSecurity.js';

const PDF_BYTES = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
]);
const SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'
);
const HTML_BYTES = Buffer.from('<!DOCTYPE html><html><body>hi</body></html>');

describe('fileSecurity', () => {
  let tmpDir: string;

  before(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'file-security-test-'));
  });

  after(async () => {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  });

  it('detectMimeTypeFromBuffer detects only allowlisted PDF and raster image magic bytes', () => {
    assert.equal(detectMimeTypeFromBuffer(PDF_BYTES), 'application/pdf');
    assert.equal(detectMimeTypeFromBuffer(PNG_BYTES), 'image/png');
    assert.equal(detectMimeTypeFromBuffer(JPEG_BYTES), 'image/jpeg');
    assert.equal(detectMimeTypeFromBuffer(GIF_BYTES), 'image/gif');
    assert.equal(detectMimeTypeFromBuffer(WEBP_BYTES), 'image/webp');

    assert.equal(detectMimeTypeFromBuffer(SVG_BYTES), null);
    assert.equal(detectMimeTypeFromBuffer(HTML_BYTES), null);
    assert.equal(detectMimeTypeFromBuffer(Buffer.from('<?xml version="1.0"?><a/>')), null);
    assert.equal(detectMimeTypeFromBuffer(Buffer.from('plain text')), null);
    assert.equal(detectMimeTypeFromBuffer(Buffer.alloc(0)), null);
  });

  it('isSafeInlineMimeType and isDisallowedInlineMimeType enforce strict allowlist/blocklist', () => {
    assert.equal(isSafeInlineMimeType('application/pdf'), true);
    assert.equal(isSafeInlineMimeType('IMAGE/PNG; charset=binary'), true);
    assert.equal(isSafeInlineMimeType('image/jpeg'), true);
    assert.equal(isSafeInlineMimeType('image/webp'), true);
    assert.equal(isSafeInlineMimeType('image/gif'), true);

    assert.equal(isSafeInlineMimeType('image/svg+xml'), false);
    assert.equal(isSafeInlineMimeType('text/html'), false);
    assert.equal(isSafeInlineMimeType('application/xml'), false);
    assert.equal(isSafeInlineMimeType('application/octet-stream'), false);

    assert.equal(isDisallowedInlineMimeType('image/svg+xml'), true);
    assert.equal(isDisallowedInlineMimeType('text/html; charset=utf-8'), true);
    assert.equal(isDisallowedInlineMimeType('application/xhtml+xml'), true);
    assert.equal(isDisallowedInlineMimeType('application/xml'), true);
    assert.equal(isDisallowedInlineMimeType('text/xml'), true);
    assert.equal(isDisallowedInlineMimeType('application/pdf'), false);
  });

  it('detectMimeTypeFromFile and resolve* helpers verify bytes on disk and reject SVG/spoofed files', async () => {
    const svgPath = path.join(tmpDir, 'diagram.svg');
    const pngPath = path.join(tmpDir, 'photo.png');
    await fs.promises.writeFile(svgPath, SVG_BYTES);
    await fs.promises.writeFile(pngPath, PNG_BYTES);

    assert.equal(await detectMimeTypeFromFile(svgPath), null);
    assert.equal(await detectMimeTypeFromFile(pngPath), 'image/png');

    // Spoofed SVG claiming image/png -> octet-stream on upload, null on preview, octet-stream on download
    assert.equal(await resolveUploadedMimeType(svgPath, 'image/png'), FALLBACK_BINARY_MIME_TYPE);
    assert.equal(await resolvePreviewMimeType(svgPath, 'image/png'), null);
    assert.equal(await resolveDownloadMimeType(svgPath, 'image/svg+xml'), FALLBACK_BINARY_MIME_TYPE);

    // Valid PNG -> image/png
    assert.equal(await resolveUploadedMimeType(pngPath, 'image/png'), 'image/png');
    assert.equal(await resolvePreviewMimeType(pngPath, 'image/png'), 'image/png');
    assert.equal(await resolveDownloadMimeType(pngPath, 'image/png'), 'image/png');

    // Valid PNG bytes with disallowed stored MIME type -> rejected for inline preview
    assert.equal(await resolvePreviewMimeType(pngPath, 'image/svg+xml'), null);
    assert.equal(await resolveUploadedMimeType(pngPath, 'text/html'), FALLBACK_BINARY_MIME_TYPE);
  });

  it('sanitizeFilename strips control characters, path separators, quotes, and semicolons', () => {
    assert.equal(sanitizeFilename('report.pdf'), 'report.pdf');
    assert.equal(
      sanitizeFilename('diagram"; filename*="injected.svg'),
      'diagram filename*=injected.svg'
    );
    assert.equal(sanitizeFilename('../../etc/passwd\r\nX-Injected: 1'), 'etcpasswdX-Injected: 1');
    assert.equal(sanitizeFilename('   ;;;"""   '), 'file');
    assert.equal(sanitizeFilename('...'), 'file');
    assert.equal(sanitizeFilename(null), 'file');
  });

  it('buildContentDisposition safely encodes ASCII, crafted, and Unicode filenames', () => {
    assert.equal(buildContentDisposition('inline', 'report.pdf'), 'inline; filename="report.pdf"');
    assert.equal(
      buildContentDisposition('attachment', 'fall-2026.pdf'),
      'attachment; filename="fall-2026.pdf"'
    );

    const crafted = buildContentDisposition('attachment', 'diagram"; filename*="injected.svg');
    assert.equal(crafted.includes('; filename*='), false);
    assert.match(crafted, /^attachment; filename="[^"]+"$/);

    const unicode = buildContentDisposition('attachment', 'スケジュール 2026.pdf');
    assert.match(unicode, /filename\*=UTF-8''/);
  });
});

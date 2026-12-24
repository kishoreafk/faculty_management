import { Response } from 'express';
import fs from 'fs';
import contentDisposition from 'content-disposition';

export const SAFE_INLINE_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export type SafeInlineMimeType = (typeof SAFE_INLINE_MIME_TYPES)[number];

const SAFE_INLINE_MIME_SET = new Set<string>(SAFE_INLINE_MIME_TYPES);

const DISALLOWED_INLINE_MIME_SET = new Set<string>([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
]);

export const FALLBACK_BINARY_MIME_TYPE = 'application/octet-stream';
export const PREVIEW_CSP_HEADER = "default-src 'none'; sandbox";

const PDF_MAGIC = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const GIF87A_MAGIC = Buffer.from('GIF87a', 'ascii');
const GIF89A_MAGIC = Buffer.from('GIF89a', 'ascii');
const RIFF_MAGIC = Buffer.from('RIFF', 'ascii');
const WEBP_MAGIC = Buffer.from('WEBP', 'ascii');

const MAGIC_READ_BYTES = 16;
const MAX_FILENAME_LENGTH = 255;

export const normalizeMimeType = (mimeType?: string | null): string => {
  if (!mimeType || typeof mimeType !== 'string') {
    return '';
  }
  return mimeType.split(';', 1)[0].trim().toLowerCase();
};

export const isSafeInlineMimeType = (
  mimeType?: string | null
): mimeType is SafeInlineMimeType => {
  return SAFE_INLINE_MIME_SET.has(normalizeMimeType(mimeType));
};

export const isDisallowedInlineMimeType = (mimeType?: string | null): boolean => {
  const normalized = normalizeMimeType(mimeType);
  if (!normalized) {
    return false;
  }
  if (DISALLOWED_INLINE_MIME_SET.has(normalized)) {
    return true;
  }
  return (
    normalized.includes('svg') ||
    normalized.includes('html') ||
    normalized.includes('xml')
  );
};

export const detectMimeTypeFromBuffer = (buffer: Buffer): SafeInlineMimeType | null => {
  if (buffer.length >= PDF_MAGIC.length && buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    return 'application/pdf';
  }
  if (buffer.length >= PNG_MAGIC.length && buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return 'image/png';
  }
  if (buffer.length >= JPEG_MAGIC.length && buffer.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC)) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= GIF87A_MAGIC.length &&
    (buffer.subarray(0, GIF87A_MAGIC.length).equals(GIF87A_MAGIC) ||
      buffer.subarray(0, GIF89A_MAGIC.length).equals(GIF89A_MAGIC))
  ) {
    return 'image/gif';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).equals(RIFF_MAGIC) &&
    buffer.subarray(8, 12).equals(WEBP_MAGIC)
  ) {
    return 'image/webp';
  }
  return null;
};

export const detectMimeTypeFromFile = async (
  filePath: string
): Promise<SafeInlineMimeType | null> => {
  const fileHandle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(MAGIC_READ_BYTES);
    const { bytesRead } = await fileHandle.read(buffer, 0, MAGIC_READ_BYTES, 0);
    return detectMimeTypeFromBuffer(buffer.subarray(0, bytesRead));
  } finally {
    await fileHandle.close();
  }
};

export const resolveUploadedMimeType = async (
  filePath: string,
  declaredMimeType?: string | null
): Promise<string> => {
  if (isDisallowedInlineMimeType(declaredMimeType)) {
    return FALLBACK_BINARY_MIME_TYPE;
  }
  const detected = await detectMimeTypeFromFile(filePath);
  return detected ?? FALLBACK_BINARY_MIME_TYPE;
};

export const resolvePreviewMimeType = async (
  filePath: string,
  storedMimeType?: string | null
): Promise<SafeInlineMimeType | null> => {
  if (isDisallowedInlineMimeType(storedMimeType)) {
    return null;
  }
  return detectMimeTypeFromFile(filePath);
};

export const resolveDownloadMimeType = async (
  filePath: string,
  storedMimeType?: string | null
): Promise<string> => {
  const verified = await resolvePreviewMimeType(filePath, storedMimeType);
  return verified ?? FALLBACK_BINARY_MIME_TYPE;
};

export const sanitizeFilename = (rawFilename?: string | null): string => {
  if (!rawFilename || typeof rawFilename !== 'string') {
    return 'file';
  }
  const cleaned = rawFilename
    .replace(/[\x00-\x1f\x7f/\\'";]/g, '')
    .trim()
    .replace(/^\.+/, '');

  if (!cleaned) {
    return 'file';
  }

  return cleaned.slice(0, MAX_FILENAME_LENGTH);
};

export const buildContentDisposition = (
  type: 'inline' | 'attachment',
  rawFilename?: string | null
): string => {
  const safeName = sanitizeFilename(rawFilename);
  return contentDisposition(safeName, { type });
};

export const applyPreviewHeaders = (
  res: Response,
  verifiedMimeType: SafeInlineMimeType,
  rawFilename?: string | null
): void => {
  res.setHeader('Content-Type', verifiedMimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', PREVIEW_CSP_HEADER);
  res.setHeader('Content-Disposition', buildContentDisposition('inline', rawFilename));
};

export const applyDownloadHeaders = (
  res: Response,
  resolvedMimeType: string,
  rawFilename?: string | null
): void => {
  const contentType = isSafeInlineMimeType(resolvedMimeType)
    ? resolvedMimeType
    : FALLBACK_BINARY_MIME_TYPE;
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', buildContentDisposition('attachment', rawFilename));
};

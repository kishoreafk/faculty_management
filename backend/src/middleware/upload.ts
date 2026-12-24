import { ErrorRequestHandler } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { unlinkIfExists } from '../utils/fileUtils.js';

export const DEFAULT_MAX_UPLOAD_FILE_SIZE = 10 * 1024 * 1024; // 10 MiB

export interface AllowedUploadType {
  extension: string;
  canonicalMimeType: string;
  allowedMimeTypes: readonly string[];
}

export const ALLOWED_UPLOAD_TYPES: Readonly<Record<string, AllowedUploadType>> = {
  '.pdf': {
    extension: '.pdf',
    canonicalMimeType: 'application/pdf',
    allowedMimeTypes: ['application/pdf'],
  },
  '.doc': {
    extension: '.doc',
    canonicalMimeType: 'application/msword',
    allowedMimeTypes: ['application/msword'],
  },
  '.docx': {
    extension: '.docx',
    canonicalMimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    allowedMimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  },
  '.xls': {
    extension: '.xls',
    canonicalMimeType: 'application/vnd.ms-excel',
    allowedMimeTypes: ['application/vnd.ms-excel'],
  },
  '.xlsx': {
    extension: '.xlsx',
    canonicalMimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    allowedMimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  },
  '.ppt': {
    extension: '.ppt',
    canonicalMimeType: 'application/vnd.ms-powerpoint',
    allowedMimeTypes: ['application/vnd.ms-powerpoint'],
  },
  '.pptx': {
    extension: '.pptx',
    canonicalMimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    allowedMimeTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  },
  '.png': {
    extension: '.png',
    canonicalMimeType: 'image/png',
    allowedMimeTypes: ['image/png'],
  },
  '.jpg': {
    extension: '.jpg',
    canonicalMimeType: 'image/jpeg',
    allowedMimeTypes: ['image/jpeg'],
  },
  '.jpeg': {
    extension: '.jpeg',
    canonicalMimeType: 'image/jpeg',
    allowedMimeTypes: ['image/jpeg'],
  },
  '.txt': {
    extension: '.txt',
    canonicalMimeType: 'text/plain',
    allowedMimeTypes: ['text/plain'],
  },
  '.csv': {
    extension: '.csv',
    canonicalMimeType: 'text/csv',
    allowedMimeTypes: ['text/csv', 'application/vnd.ms-excel', 'text/plain'],
  },
};

export const ALLOWED_UPLOAD_EXTENSIONS = Object.keys(ALLOWED_UPLOAD_TYPES);

export class UploadValidationError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 415, code = 'UNSUPPORTED_FILE_TYPE') {
    super(message);
    this.name = 'UploadValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ValidatedUploadInfo {
  extension: string;
  mimeType: string;
}

export const getMaxUploadFileSize = (envValue = process.env.MAX_UPLOAD_FILE_SIZE_BYTES): number => {
  if (!envValue) {
    return DEFAULT_MAX_UPLOAD_FILE_SIZE;
  }
  const parsed = Number.parseInt(envValue, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_UPLOAD_FILE_SIZE;
};

export const validateUploadMetadata = (
  originalname: string,
  mimetype: string
): ValidatedUploadInfo => {
  const ext = path.extname(originalname || '').toLowerCase();
  const spec = ALLOWED_UPLOAD_TYPES[ext];
  const normalizedMime = (mimetype || '').split(';')[0].trim().toLowerCase();

  if (!spec || !spec.allowedMimeTypes.includes(normalizedMime)) {
    throw new UploadValidationError(
      `Unsupported file type. Allowed extensions: ${ALLOWED_UPLOAD_EXTENSIONS.join(', ')}`,
      415,
      'UNSUPPORTED_FILE_TYPE'
    );
  }

  return {
    extension: spec.extension,
    mimeType: spec.canonicalMimeType,
  };
};

const MAGIC_BYTES_READ_LENGTH = 512;

const hasPrefix = (buffer: Buffer, signature: readonly number[]): boolean => {
  if (buffer.length < signature.length) {
    return false;
  }
  for (let i = 0; i < signature.length; i++) {
    if (buffer[i] !== signature[i]) {
      return false;
    }
  }
  return true;
};

const DISALLOWED_TEXT_PREFIXES = [
  '<!doctype html',
  '<html',
  '<svg',
  '<script',
  '<?xml',
  '#!',
];

const isSafePlainTextHeader = (header: Buffer, isTruncated: boolean): boolean => {
  if (header.length === 0) {
    return true;
  }

  for (let i = 0; i < header.length; i++) {
    const byte = header[i];
    if (byte === 0x00) {
      return false;
    }
    if (byte < 0x09 || byte === 0x0b || (byte >= 0x0e && byte <= 0x1f)) {
      return false;
    }
  }

  // If the read was truncated at 512 bytes, trim up to 3 trailing bytes that could
  // belong to a split multi-byte UTF-8 sequence before strict UTF-8 decoding.
  let decodeSlice = header;
  if (isTruncated && header.length >= 4) {
    let end = header.length;
    while (end > header.length - 4 && (header[end - 1] & 0xc0) === 0x80) {
      end--;
    }
    if (end > 0 && (header[end - 1] & 0x80) !== 0) {
      end--;
    }
    decodeSlice = header.subarray(0, end);
  }

  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(decodeSlice);
  } catch {
    return false;
  }

  const normalized = decoded.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  return !DISALLOWED_TEXT_PREFIXES.some((prefix) => normalized.startsWith(prefix));
};

export const verifyFileMagicBytes = async (
  filePath: string,
  extension: string
): Promise<boolean> => {
  const fileHandle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(MAGIC_BYTES_READ_LENGTH);
    const { bytesRead } = await fileHandle.read(buffer, 0, MAGIC_BYTES_READ_LENGTH, 0);
    const header = buffer.subarray(0, bytesRead);

    switch (extension) {
      case '.pdf':
        return hasPrefix(header, [0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
      case '.png':
        return hasPrefix(header, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      case '.jpg':
      case '.jpeg':
        return hasPrefix(header, [0xff, 0xd8, 0xff]);
      case '.doc':
      case '.xls':
      case '.ppt':
        return hasPrefix(header, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]); // OLE2
      case '.docx':
      case '.xlsx':
      case '.pptx':
        return (
          hasPrefix(header, [0x50, 0x4b, 0x03, 0x04]) ||
          hasPrefix(header, [0x50, 0x4b, 0x05, 0x06]) ||
          hasPrefix(header, [0x50, 0x4b, 0x07, 0x08])
        ); // ZIP/OOXML
      case '.txt':
      case '.csv':
        return isSafePlainTextHeader(header, bytesRead === MAGIC_BYTES_READ_LENGTH);
      default:
        return false;
    }
  } finally {
    await fileHandle.close();
  }
};

export const validateUploadedFile = async (
  file: Express.Multer.File
): Promise<ValidatedUploadInfo> => {
  const validated = validateUploadMetadata(file.originalname, file.mimetype);
  const signatureMatches = await verifyFileMagicBytes(file.path, validated.extension);

  if (!signatureMatches) {
    throw new UploadValidationError(
      'File content does not match its declared file type',
      415,
      'INVALID_FILE_SIGNATURE'
    );
  }

  return validated;
};

export const createUploadMiddleware = (
  maxFileSizeBytes = getMaxUploadFileSize(),
  dest = 'uploads/temp/'
) =>
  multer({
    dest,
    limits: {
      fileSize: maxFileSizeBytes,
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      try {
        validateUploadMetadata(file.originalname, file.mimetype);
        cb(null, true);
      } catch (error) {
        cb(error as Error);
      }
    },
  });

export const createUploadErrorHandler = (
  maxFileSizeBytes = getMaxUploadFileSize()
): ErrorRequestHandler => {
  return (err, req, res, next) => {
    const tempFilePath = (req as { file?: Express.Multer.File }).file?.path;

    if (err instanceof UploadValidationError) {
      if (tempFilePath) {
        void unlinkIfExists(tempFilePath).catch(() => {});
      }
      return res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
    }

    if (err instanceof multer.MulterError) {
      if (tempFilePath) {
        void unlinkIfExists(tempFilePath).catch(() => {});
      }
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: 'File too large',
          code: err.code,
          maxFileSizeBytes,
        });
      }
      return res.status(400).json({
        error: err.message,
        code: err.code,
      });
    }

    return next(err);
  };
};

export const uploadErrorHandler = createUploadErrorHandler();

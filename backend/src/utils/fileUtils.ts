import { Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import { pipeline } from 'stream/promises';

export const computeFileSha256 = async (filePath: string): Promise<string> => {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest('hex');
};

export const fileExists = async (filePath: string): Promise<boolean> => {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
};

export const unlinkIfExists = async (filePath: string): Promise<void> => {
  try {
    await fs.promises.unlink(filePath);
  } catch (error: any) {
    if (error?.code !== 'ENOENT') {
      throw error;
    }
  }
};

export const streamFileToResponse = (filePath: string, res: Response): void => {
  const fileStream = fs.createReadStream(filePath);

  fileStream.on('error', (error: NodeJS.ErrnoException) => {
    console.error('File stream error:', error);
    if (!res.headersSent) {
      res.removeHeader('Content-Disposition');
      const status = error.code === 'ENOENT' ? 404 : 500;
      const message = error.code === 'ENOENT' ? 'File not found on disk' : 'Error reading file';
      res.status(status).json({ error: message });
    } else {
      res.destroy(error);
    }
  });

  res.on('close', () => {
    if (!fileStream.destroyed) {
      fileStream.destroy();
    }
  });

  fileStream.pipe(res);
};

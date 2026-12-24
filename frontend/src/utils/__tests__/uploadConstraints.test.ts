import { describe, it, expect } from 'vitest';
import {
  ALLOWED_UPLOAD_ACCEPT,
  MAX_UPLOAD_FILE_SIZE_BYTES,
  UPLOAD_GUIDANCE_TEXT,
  validateClientUploadFile,
} from '../uploadConstraints';

describe('uploadConstraints', () => {
  it('includes expected academic document and image extensions in accept list and excludes active web/executable types', () => {
    expect(ALLOWED_UPLOAD_ACCEPT).toContain('.pdf');
    expect(ALLOWED_UPLOAD_ACCEPT).toContain('.docx');
    expect(ALLOWED_UPLOAD_ACCEPT).toContain('.png');
    expect(ALLOWED_UPLOAD_ACCEPT).not.toContain('.html');
    expect(ALLOWED_UPLOAD_ACCEPT).not.toContain('.svg');
    expect(ALLOWED_UPLOAD_ACCEPT).not.toContain('.js');
    expect(ALLOWED_UPLOAD_ACCEPT).not.toContain('.exe');
    expect(UPLOAD_GUIDANCE_TEXT).toContain('10 MB');
  });

  it('accepts valid files within the 10 MB limit', () => {
    const file = new File(['%PDF-1.4\nhello'], 'syllabus.pdf', { type: 'application/pdf' });
    expect(validateClientUploadFile(file)).toBeNull();
  });

  it('rejects disallowed extensions and oversized files with clear messages', () => {
    const htmlFile = new File(['<html></html>'], 'page.html', { type: 'text/html' });
    expect(validateClientUploadFile(htmlFile)).toContain('Unsupported file type');

    const oversizedFile = new File(['x'], 'large.pdf', { type: 'application/pdf' });
    Object.defineProperty(oversizedFile, 'size', { value: MAX_UPLOAD_FILE_SIZE_BYTES + 1 });
    expect(validateClientUploadFile(oversizedFile)).toContain('10 MB');
  });
});

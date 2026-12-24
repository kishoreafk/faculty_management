export const ALLOWED_UPLOAD_EXTENSIONS = [
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.png',
  '.jpg',
  '.jpeg',
  '.txt',
  '.csv',
] as const;

export const ALLOWED_UPLOAD_ACCEPT = ALLOWED_UPLOAD_EXTENSIONS.join(',');

export const MAX_UPLOAD_FILE_SIZE_MB = 10;
export const MAX_UPLOAD_FILE_SIZE_BYTES = MAX_UPLOAD_FILE_SIZE_MB * 1024 * 1024;

export const UPLOAD_GUIDANCE_TEXT = `Allowed formats: PDF, DOC, DOCX, XLS, XLSX, PPT, PPTX, PNG, JPG, JPEG, TXT, CSV. Max file size: ${MAX_UPLOAD_FILE_SIZE_MB} MB.`;

export const validateClientUploadFile = (file: File): string | null => {
  const dotIndex = file.name.lastIndexOf('.');
  const extension = dotIndex >= 0 ? file.name.slice(dotIndex).toLowerCase() : '';

  if (!(ALLOWED_UPLOAD_EXTENSIONS as readonly string[]).includes(extension)) {
    return `Unsupported file type. Allowed extensions: ${ALLOWED_UPLOAD_EXTENSIONS.join(', ')}.`;
  }

  if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
    return `File exceeds the maximum allowed size of ${MAX_UPLOAD_FILE_SIZE_MB} MB.`;
  }

  return null;
};

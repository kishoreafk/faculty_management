export const ALLOWED_PREVIEW_MIME_TYPES = new Set<string>([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const normalizeMimeType = (mimeType?: string | null): string => {
  if (!mimeType || typeof mimeType !== 'string') {
    return '';
  }
  return mimeType.split(';', 1)[0].trim().toLowerCase();
};

export const isPreviewableMimeType = (mimeType?: string | null): boolean => {
  return ALLOWED_PREVIEW_MIME_TYPES.has(normalizeMimeType(mimeType));
};

export const previewProtectedFile = async (endpointUrl: string): Promise<void> => {
  const token = localStorage.getItem('accessToken');
  const res = await fetch(endpointUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  if (!res.ok) {
    let errorMessage = 'Failed to preview file';
    try {
      const data = await res.json();
      if (typeof data?.error === 'string' && data.error.trim()) {
        errorMessage = data.error;
      }
    } catch {
      // Ignore non-JSON error responses
    }
    throw new Error(errorMessage);
  }

  const contentType = normalizeMimeType(res.headers.get('content-type'));
  if (!isPreviewableMimeType(contentType)) {
    throw new Error('Preview not available for this file type');
  }

  const rawBlob = await res.blob();
  const safeBlob = new Blob([rawBlob], { type: contentType });
  const url = URL.createObjectURL(safeBlob);
  window.open(url, '_blank', 'noopener,noreferrer');
};

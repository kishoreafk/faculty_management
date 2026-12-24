import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isPreviewableMimeType, previewProtectedFile } from '../filePreview';

describe('filePreview', () => {
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalWindowOpen = window.open;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('accessToken', 'test-jwt-token');
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/safe-preview');
    window.open = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    window.open = originalWindowOpen;
    vi.restoreAllMocks();
  });

  it('allows only PDF and safe raster image MIME types', () => {
    expect(isPreviewableMimeType('application/pdf')).toBe(true);
    expect(isPreviewableMimeType('image/png')).toBe(true);
    expect(isPreviewableMimeType('image/jpeg')).toBe(true);
    expect(isPreviewableMimeType('image/webp')).toBe(true);
    expect(isPreviewableMimeType('image/gif')).toBe(true);
    expect(isPreviewableMimeType('IMAGE/PNG; charset=binary')).toBe(true);

    expect(isPreviewableMimeType('image/svg+xml')).toBe(false);
    expect(isPreviewableMimeType('text/html')).toBe(false);
    expect(isPreviewableMimeType('application/xhtml+xml')).toBe(false);
    expect(isPreviewableMimeType('application/xml')).toBe(false);
    expect(isPreviewableMimeType('application/octet-stream')).toBe(false);
    expect(isPreviewableMimeType('')).toBe(false);
    expect(isPreviewableMimeType(null)).toBe(false);
  });

  it('rejects image/svg+xml and text/html responses without creating a blob URL or opening a window', async () => {
    for (const unsafeType of ['image/svg+xml', 'text/html; charset=utf-8', 'application/xml']) {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', {
          status: 200,
          headers: { 'Content-Type': unsafeType },
        })
      );

      await expect(previewProtectedFile('/api/vaultify/files/1/preview')).rejects.toThrow(
        'Preview not available for this file type'
      );
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(window.open).not.toHaveBeenCalled();
    }
  });

  it('rejects non-OK responses without creating a blob URL', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Preview not available for this file type' }), {
        status: 415,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(previewProtectedFile('/api/timetables/1/preview')).rejects.toThrow(
      'Preview not available for this file type'
    );
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it('creates a blob URL and opens a new tab for allowlisted PDF and PNG responses', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })
    );

    await previewProtectedFile('/api/vaultify/files/42/preview');

    expect(globalThis.fetch).toHaveBeenCalledWith('/api/vaultify/files/42/preview', {
      headers: { Authorization: 'Bearer test-jwt-token' },
    });
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    const createdBlob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(createdBlob.type).toBe('application/pdf');
    expect(window.open).toHaveBeenCalledWith(
      'blob:http://localhost/safe-preview',
      '_blank',
      'noopener,noreferrer'
    );
  });
});

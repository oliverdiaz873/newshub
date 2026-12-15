import { coverUrl, publicApiUrl } from './cover-url';

describe('coverUrl', () => {
  it('keeps legacy storefront-relative paths untouched', () => {
    expect(coverUrl({ id: 'x', storageKey: '/images/news/politica/congreso.avif' })).toBe(
      '/images/news/politica/congreso.avif',
    );
  });

  it('resolves uploaded keys to the public media route, never the key', () => {
    const url = coverUrl({ id: 'abc', storageKey: 'ab/abc.jpg' });
    expect(url).toBe(`${publicApiUrl()}/api/v1/media/abc/content`);
    expect(url).not.toContain('ab/abc.jpg');
  });

  it('returns empty string without cover', () => {
    expect(coverUrl(null)).toBe('');
  });

  it('uses API_PUBLIC_URL for uploaded objects (unchanged for Tigris bytes delivery)', () => {
    const saved = process.env.API_PUBLIC_URL;
    process.env.API_PUBLIC_URL = 'https://newshub-mc3o.onrender.com';
    try {
      expect(coverUrl({ id: '11111111-1111-4111-8111-111111111111', storageKey: 'ab/12345678-1234-1234-1234-123456789012.jpg' })).toBe(
        'https://newshub-mc3o.onrender.com/api/v1/media/11111111-1111-4111-8111-111111111111/content',
      );
    } finally {
      if (saved === undefined) delete process.env.API_PUBLIC_URL;
      else process.env.API_PUBLIC_URL = saved;
    }
  });
});

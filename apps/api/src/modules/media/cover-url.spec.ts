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

  describe('with the S3 provider', () => {
    const KEYS = ['STORAGE_PROVIDER', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_DELIVERY'] as const;
    let saved: Record<string, string | undefined>;

    beforeEach(() => {
      saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
      process.env.STORAGE_PROVIDER = 's3';
      process.env.S3_ENDPOINT = 'https://t3.storage.dev';
      process.env.S3_BUCKET = 'newshub-media';
      process.env.S3_ACCESS_KEY_ID = 'tid_test-access-key';
      process.env.S3_SECRET_ACCESS_KEY = 'tsec_test-secret';
      delete process.env.S3_DELIVERY;
    });

    afterEach(() => {
      for (const k of KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });

    const KEY = 'ab/01234567-89ab-cdef-0123-456789abcdef.jpg';

    it('resolves uploaded covers to the deterministic public bucket URL', () => {
      expect(coverUrl({ id: 'abc', storageKey: KEY })).toBe(
        `https://newshub-media.t3.tigrisbucket.io/${KEY}`,
      );
    });

    it('keeps legacy storefront-relative paths untouched', () => {
      expect(coverUrl({ id: 'x', storageKey: '/images/news/politica/congreso.avif' })).toBe(
        '/images/news/politica/congreso.avif',
      );
    });

    it('falls back to the API media route in proxy delivery mode', () => {
      process.env.S3_DELIVERY = 'proxy';
      expect(coverUrl({ id: 'abc', storageKey: KEY })).toBe(
        `${publicApiUrl()}/api/v1/media/abc/content`,
      );
    });
  });
});

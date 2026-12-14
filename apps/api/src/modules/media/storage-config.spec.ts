import { publicObjectUrl, resolveStorageConfig } from './storage-config';

const VALID_KEY = 'ab/01234567-89ab-cdef-0123-456789abcdef.jpg';

const s3Env = (over: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  STORAGE_PROVIDER: 's3',
  S3_ENDPOINT: 'https://t3.storage.dev',
  S3_BUCKET: 'newshub-media',
  S3_ACCESS_KEY_ID: 'tid_test-access-key',
  S3_SECRET_ACCESS_KEY: 'tsec_test-secret',
  ...over,
});

describe('resolveStorageConfig', () => {
  it('defaults to local without requiring any S3 credentials', () => {
    expect(resolveStorageConfig({})).toEqual({ provider: 'local', root: 'storage' });
    expect(resolveStorageConfig({ STORAGE_PROVIDER: 'local' }).provider).toBe('local');
  });

  it('resolves a complete S3 config with region auto and public-url delivery', () => {
    const config = resolveStorageConfig(s3Env());
    expect(config).toMatchObject({
      provider: 's3',
      endpoint: 'https://t3.storage.dev',
      region: 'auto',
      bucket: 'newshub-media',
      delivery: 'public-url',
      publicBaseUrl: 'https://newshub-media.t3.tigrisbucket.io',
    });
  });

  it.each(['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const)(
    'fails explicitly naming %s when a required S3 variable is missing',
    (name) => {
      const env = s3Env();
      delete env[name];
      expect(() => resolveStorageConfig(env)).toThrow(`Missing required environment variables for STORAGE_PROVIDER=s3: ${name}`);
      // Never echo secret values in configuration errors.
      try {
        resolveStorageConfig(env);
      } catch (error) {
        expect(String(error)).not.toContain('tsec_test-secret');
      }
    },
  );

  it('rejects an unknown provider', () => {
    expect(() => resolveStorageConfig({ STORAGE_PROVIDER: 'ftp' })).toThrow(/STORAGE_PROVIDER must be/);
  });

  it('rejects a non-absolute S3 endpoint', () => {
    expect(() => resolveStorageConfig(s3Env({ S3_ENDPOINT: 't3.storage.dev' }))).toThrow(
      /S3_ENDPOINT must be an absolute/,
    );
  });

  it('rejects an unknown delivery mode and accepts proxy', () => {
    expect(() => resolveStorageConfig(s3Env({ S3_DELIVERY: 'signed' }))).toThrow(/S3_DELIVERY must be/);
    expect(resolveStorageConfig(s3Env({ S3_DELIVERY: 'proxy' }))).toMatchObject({ delivery: 'proxy' });
  });

  it('honors an explicit region and public base URL override', () => {
    const config = resolveStorageConfig(
      s3Env({ S3_REGION: 'eu', S3_PUBLIC_BASE_URL: 'https://assets.example.com/' }),
    );
    expect(config).toMatchObject({ region: 'eu', publicBaseUrl: 'https://assets.example.com' });
  });
});

describe('publicObjectUrl', () => {
  it('derives the Tigris public bucket URL for valid keys', () => {
    expect(publicObjectUrl(resolveStorageConfig(s3Env()), VALID_KEY)).toBe(
      `https://newshub-media.t3.tigrisbucket.io/${VALID_KEY}`,
    );
  });

  it('returns null for local provider, proxy delivery and invalid keys', () => {
    expect(publicObjectUrl(resolveStorageConfig({}), VALID_KEY)).toBeNull();
    expect(publicObjectUrl(resolveStorageConfig(s3Env({ S3_DELIVERY: 'proxy' })), VALID_KEY)).toBeNull();
    expect(publicObjectUrl(resolveStorageConfig(s3Env()), '../../etc/passwd')).toBeNull();
    expect(publicObjectUrl(resolveStorageConfig(s3Env()), '/images/news/x.jpg')).toBeNull();
  });
});

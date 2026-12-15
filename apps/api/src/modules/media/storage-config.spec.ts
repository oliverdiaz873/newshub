import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveStorageConfig } from './storage-config';
import { createStorageService, StorageService } from './storage.service';
import { S3StorageService } from './s3-storage.service';

const baseEnv = { ...process.env } as NodeJS.ProcessEnv;

function env(over: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) if (typeof v === 'string') out[k] = v;
  for (const k of [
    'STORAGE_PROVIDER', 'S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET',
    'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_TIMEOUT_MS', 'MEDIA_DIR', 'NODE_ENV',
  ]) delete out[k];
  for (const [k, v] of Object.entries(over)) if (v !== undefined) out[k] = v;
  return out as NodeJS.ProcessEnv;
}

const s3Required = {
  S3_ENDPOINT: 'https://t3.storage.dev',
  S3_BUCKET: 'newshub-media-test',
  S3_ACCESS_KEY_ID: 'test-access-key',
  S3_SECRET_ACCESS_KEY: 'test-secret-key',
};

describe('resolveStorageConfig', () => {
  it('defaults to local outside production', () => {
    expect(resolveStorageConfig(env({}))).toEqual({ provider: 'local', root: 'storage' });
  });

  it('uses MEDIA_DIR for local outside production', () => {
    expect(resolveStorageConfig(env({ STORAGE_PROVIDER: 'local', MEDIA_DIR: '/tmp/media' })))
      .toEqual({ provider: 'local', root: '/tmp/media' });
  });

  it('refuses to fall back to local in production when provider is unset', () => {
    expect(() => resolveStorageConfig(env({ NODE_ENV: 'production' })))
      .toThrow(/STORAGE_PROVIDER is required in production/);
  });

  it('rejects explicit local storage in production', () => {
    expect(() => resolveStorageConfig(env({ NODE_ENV: 'production', STORAGE_PROVIDER: 'local' })))
      .toThrow(/not allowed in production/);
  });

  it('rejects an unknown provider', () => {
    expect(() => resolveStorageConfig(env({ STORAGE_PROVIDER: 'r2' })))
      .toThrow(/must be "local" or "s3"/);
  });

  it('fails fast listing missing S3 variables by name (never values)', () => {
    let message = '';
    try {
      resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', S3_BUCKET: 'b' }));
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain('S3_ENDPOINT');
    expect(message).toContain('S3_ACCESS_KEY_ID');
    expect(message).toContain('S3_SECRET_ACCESS_KEY');
    expect(message).not.toContain('S3_BUCKET is required');
  });

  it('validates the endpoint URL', () => {
    expect(() => resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', ...s3Required, S3_ENDPOINT: 'not-a-url' })))
      .toThrow(/S3_ENDPOINT/);
  });

  it('resolves a valid s3 config with region defaulting to auto', () => {
    const cfg = resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', ...s3Required }));
    expect(cfg.provider).toBe('s3');
    if (cfg.provider === 's3') {
      expect(cfg.region).toBe('auto');
      expect(cfg.bucket).toBe('newshub-media-test');
      expect(cfg.endpoint).toBe('https://t3.storage.dev');
    }
  });

  it('honors an explicit region', () => {
    const cfg = resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', ...s3Required, S3_REGION: 'us-east-1' }));
    expect(cfg.provider === 's3' && cfg.region).toBe('us-east-1');
  });

  it('defaults the transport timeout and honors S3_TIMEOUT_MS', () => {
    const dflt = resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', ...s3Required }));
    expect(dflt.provider === 's3' && dflt.timeoutMs).toBe(15_000);
    const custom = resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', ...s3Required, S3_TIMEOUT_MS: '3000' }));
    expect(custom.provider === 's3' && custom.timeoutMs).toBe(3000);
  });

  it('rejects invalid timeout values', () => {
    for (const bad of ['0', '99', '300001', 'abc', '1.5']) {
      expect(() =>
        resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', ...s3Required, S3_TIMEOUT_MS: bad })),
      ).toThrow(/S3_TIMEOUT_MS/);
    }
  });

  it('requires https endpoints outside loopback development', () => {
    expect(() =>
      resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', ...s3Required, S3_ENDPOINT: 'http://t3.storage.dev' })),
    ).toThrow(/must use https/);
    expect(() =>
      resolveStorageConfig(env({ NODE_ENV: 'production', STORAGE_PROVIDER: 's3', ...s3Required, S3_ENDPOINT: 'http://localhost:9000' })),
    ).toThrow(/must use https/);
    const loopback = resolveStorageConfig(
      env({ STORAGE_PROVIDER: 's3', ...s3Required, S3_ENDPOINT: 'http://localhost:9000' }),
    );
    expect(loopback.provider).toBe('s3');
  });

  it('rejects credentials embedded in the endpoint URL', () => {
    expect(() =>
      resolveStorageConfig(env({ STORAGE_PROVIDER: 's3', ...s3Required, S3_ENDPOINT: 'https://user:pass@t3.storage.dev' })),
    ).toThrow(/must not contain credentials/);
  });
});

describe('createStorageService (factory selection)', () => {
  it('selects the S3 provider for a valid s3 configuration', () => {
    const storage = createStorageService(env({ STORAGE_PROVIDER: 's3', ...s3Required }));
    expect(storage).toBeInstanceOf(S3StorageService);
  });

  it('selects the local filesystem provider outside production', () => {
    const storage = createStorageService(env({ STORAGE_PROVIDER: 'local', MEDIA_DIR: join(tmpdir(), 'nh-factory-test') }));
    expect(storage).toBeInstanceOf(StorageService);
  });

  it('propagates production fail-fast from the factory', () => {
    expect(() => createStorageService(env({ NODE_ENV: 'production' }))).toThrow(
      /STORAGE_PROVIDER is required in production/,
    );
  });
});

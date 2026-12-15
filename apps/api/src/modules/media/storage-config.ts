import { randomUUID } from 'node:crypto';

/**
 * Media storage configuration.
 *
 * Two providers behind one contract (see storage.service.ts):
 * - `local`: filesystem under MEDIA_DIR. Development/E2E only — the
 *   filesystem of a Render web service is ephemeral, so production
 *   NEVER uses it.
 * - `s3`: an S3-compatible object store (Tigris in production). The
 *   bucket is expected to be PRIVATE: objects are read back only
 *   through the API's existing public content route
 *   (`GET /api/v1/media/:id/content`), which proxies the bytes. No
 *   public bucket URLs and no presigned URLs are minted for published
 *   editorial images (presigned expiry would break <img>/social/SEO
 *   consumers of long-lived article URLs).
 *
 * Provider selection fails fast:
 * - production without STORAGE_PROVIDER, or with `local`, throws at
 *   startup instead of silently degrading to ephemeral disk;
 * - `s3` with incomplete S3_* configuration throws listing the
 *   missing variable NAMES (never values).
 *
 * Environment values here are backend-only. NEVER expose S3
 * credentials via NEXT_PUBLIC_* variables.
 */
export type StorageConfig =
  | { provider: 'local'; root: string }
  | {
      provider: 's3';
      endpoint: string;
      region: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      /** Per-request transport timeout (ms) for object-store calls. */
      timeoutMs: number;
    };

/**
 * Opaque server-generated keys: `<2-hex>/<uuid>.<ext>`. This is the
 * exact format the filesystem provider has always produced, so
 * existing `media_assets.storage_key` references keep working
 * unchanged on S3.
 */
export const STORAGE_KEY_PATTERN = /^[0-9a-f]{2}\/[0-9a-f-]{36}\.[a-z0-9]{3,5}$/;

export function isValidStorageKey(key: string): boolean {
  return STORAGE_KEY_PATTERN.test(key);
}

/** Generates a new opaque key; the client filename never influences it. */
export function generateStorageKey(ext: string): string {
  const name = `${randomUUID()}.${ext}`;
  return `${name.slice(0, 2)}/${name}`;
}

function requiredVars(env: NodeJS.ProcessEnv, names: string[]): string[] {
  return names.filter((name) => !env[name]?.trim());
}

function parseAbsoluteHttpUrl(value: string, varName: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`[storage] ${varName} must be an absolute http(s) URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`[storage] ${varName} must use http or https.`);
  }
  return url;
}

export function resolveStorageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const isProduction = env.NODE_ENV === 'production';
  const provider = env.STORAGE_PROVIDER?.trim().toLowerCase();

  if (!provider) {
    if (isProduction) {
      throw new Error(
        '[storage] STORAGE_PROVIDER is required in production (expected "s3"). ' +
          'Refusing to fall back to local filesystem storage, which is ephemeral on Render.',
      );
    }
    return { provider: 'local', root: env.MEDIA_DIR?.trim() || 'storage' };
  }

  if (provider === 'local') {
    if (isProduction) {
      throw new Error(
        '[storage] STORAGE_PROVIDER=local is not allowed in production (ephemeral filesystem). ' +
          'Set STORAGE_PROVIDER=s3 with the S3_* backend variables.',
      );
    }
    return { provider: 'local', root: env.MEDIA_DIR?.trim() || 'storage' };
  }

  if (provider !== 's3') {
    throw new Error(
      `[storage] STORAGE_PROVIDER must be "local" or "s3" (got "${env.STORAGE_PROVIDER}").`,
    );
  }

  const missing = requiredVars(env, [
    'S3_ENDPOINT',
    'S3_BUCKET',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
  ]);
  if (missing.length > 0) {
    throw new Error(
      `[storage] Missing required environment variables for STORAGE_PROVIDER=s3: ${missing.join(', ')}. ` +
        'Set them in the API environment (see apps/api/.env.example). ' +
        'Refusing to fall back to local storage.',
    );
  }

  const endpoint = (env.S3_ENDPOINT ?? '').trim().replace(/\/+$/, '');
  const endpointUrl = parseAbsoluteHttpUrl(endpoint, 'S3_ENDPOINT');
  if (endpointUrl.username || endpointUrl.password) {
    throw new Error('[storage] S3_ENDPOINT must not contain credentials; use S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY.');
  }
  const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(endpointUrl.hostname);
  if (endpointUrl.protocol !== 'https:' && !(endpointUrl.protocol === 'http:' && isLoopback && !isProduction)) {
    throw new Error(
      '[storage] S3_ENDPOINT must use https (plain http is allowed only for loopback endpoints in development).',
    );
  }
  const bucket = (env.S3_BUCKET ?? '').trim();
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(bucket) || bucket.includes('..')) {
    throw new Error('[storage] S3_BUCKET is not a valid bucket name.');
  }

  const timeoutRaw = env.S3_TIMEOUT_MS?.trim();
  let timeoutMs = 15_000;
  if (timeoutRaw) {
    timeoutMs = Number(timeoutRaw);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300_000) {
      throw new Error('[storage] S3_TIMEOUT_MS must be an integer between 100 and 300000.');
    }
  }

  return {
    provider: 's3',
    endpoint,
    region: env.S3_REGION?.trim() || 'auto',
    bucket,
    accessKeyId: (env.S3_ACCESS_KEY_ID ?? '').trim(),
    secretAccessKey: (env.S3_SECRET_ACCESS_KEY ?? '').trim(),
    timeoutMs,
  };
}

import { randomUUID } from 'node:crypto';

/**
 * Media storage configuration (Fase 3).
 *
 * Two providers behind one contract (see storage.service.ts):
 * - `local`: filesystem under MEDIA_DIR (development, Docker, E2E). Default,
 *   unchanged from the pre-Fase 3 behavior; needs no credentials.
 * - `s3`: any S3-compatible object store (Tigris is the target). Requires the
 *   full S3_* configuration below and FAILS FAST at startup when incomplete —
 *   it never silently falls back to local storage.
 *
 * Delivery modes for `s3`:
 * - `public-url` (default): covers resolve to a deterministic public object
 *   URL and are served directly from the bucket (no Render bandwidth). This
 *   requires a *public-read* bucket. NOTE: per Tigris' official docs,
 *   organizations created after 2026-05-18 need payment-method verification
 *   to use public buckets — if that cannot be satisfied under a $0/no-card
 *   constraint, use `proxy` instead (see below) and revisit later.
 * - `proxy`: the bucket stays private; the API fetches the object and streams
 *   it back through the existing `/api/v1/media/:id/content` route. Costs
 *   Render bandwidth on every view — fallback, not the default.
 *
 * Environment values here are backend-only. NEVER expose S3 credentials via
 * NEXT_PUBLIC_* variables.
 */
export type S3DeliveryMode = 'public-url' | 'proxy';

export type StorageConfig =
  | { provider: 'local'; root: string }
  | {
      provider: 's3';
      endpoint: string;
      region: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      delivery: S3DeliveryMode;
      /** Base URL for public object URLs (no trailing slash). */
      publicBaseUrl: string;
    };

/**
 * Opaque server-generated keys: `<2-hex>/<uuid>.<ext>`. This is the exact
 * format the filesystem provider has always produced, so existing
 * `media_assets.storage_key` references keep working unchanged on S3.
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
    throw new Error(
      `[storage] ${varName} must be an absolute http(s) URL (got an invalid URL).`,
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`[storage] ${varName} must use http or https.`);
  }
  return url;
}

export function resolveStorageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const provider = env.STORAGE_PROVIDER?.trim().toLowerCase() || 'local';

  if (provider === 'local') {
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
  parseAbsoluteHttpUrl(endpoint, 'S3_ENDPOINT');
  const bucket = (env.S3_BUCKET ?? '').trim();

  const deliveryRaw = env.S3_DELIVERY?.trim().toLowerCase() || 'public-url';
  if (deliveryRaw !== 'public-url' && deliveryRaw !== 'proxy') {
    throw new Error(
      `[storage] S3_DELIVERY must be "public-url" or "proxy" (got "${env.S3_DELIVERY}").`,
    );
  }

  const publicBaseOverride = env.S3_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  let publicBaseUrl: string;
  if (publicBaseOverride) {
    parseAbsoluteHttpUrl(publicBaseOverride, 'S3_PUBLIC_BASE_URL');
    publicBaseUrl = publicBaseOverride;
  } else {
    // Tigris public buckets are served from dedicated public domains, NOT
    // from the API endpoint (t3.storage.dev is for authenticated requests).
    // Virtual-hosted style: https://<bucket>.t3.tigrisbucket.io/<key>
    // (bucket names containing dots break the wildcard certificate; use
    // S3_PUBLIC_BASE_URL with a custom domain for those).
    publicBaseUrl = `https://${bucket}.t3.tigrisbucket.io`;
  }

  return {
    provider: 's3',
    endpoint,
    region: env.S3_REGION?.trim() || 'auto',
    bucket,
    accessKeyId: (env.S3_ACCESS_KEY_ID ?? '').trim(),
    secretAccessKey: (env.S3_SECRET_ACCESS_KEY ?? '').trim(),
    delivery: deliveryRaw,
    publicBaseUrl,
  };
}

/**
 * Deterministic public URL for an object, or null when this configuration
 * does not serve objects publicly (local provider, proxy delivery, or an
 * invalid/arbitrary key — public URLs are never built from unvalidated keys).
 */
export function publicObjectUrl(config: StorageConfig, key: string): string | null {
  if (config.provider !== 's3' || config.delivery !== 'public-url') return null;
  if (!isValidStorageKey(key)) return null;
  return `${config.publicBaseUrl}/${key}`;
}

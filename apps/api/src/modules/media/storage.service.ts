import { mkdirSync, existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  generateStorageKey,
  isValidStorageKey,
  publicObjectUrl,
  resolveStorageConfig,
  type StorageConfig,
} from './storage-config';

/**
 * How a stored object is delivered to a client through the public content
 * route. Explicit and typed so consumers never branch on provider names and
 * never receive a fake filesystem path for a remote object:
 * - `file`: local provider — serve this absolute path from disk.
 * - `bytes`: proxy delivery — serve these bytes (fetched from the bucket).
 * - `redirect`: public-url delivery — 302 to the deterministic public URL.
 */
export type StorageDelivery =
  | { kind: 'file'; absolutePath: string }
  | { kind: 'bytes'; bytes: Buffer }
  | { kind: 'redirect'; url: string };

/**
 * Media storage contract (Fase 3). Both providers preserve the historical
 * opaque key format (`<2-hex>/<uuid>.<ext>`), so existing
 * `media_assets.storage_key` references work unchanged on either provider.
 * Client filenames never influence keys; keys are always server-generated
 * and validated before any filesystem or remote operation.
 */
export interface MediaStorage {
  /** Stores bytes under a fresh server-generated key; returns the key. */
  save(bytes: Buffer, ext: string, contentType?: string): Promise<string>;
  /** Full object bytes, or null when the key is invalid or the object is missing. */
  read(key: string): Promise<Buffer | null>;
  /** Whether an object exists under a valid key. Provider errors propagate. */
  exists(key: string): Promise<boolean>;
  /** Deletes by valid key. Invalid keys are a no-op; deletes are idempotent. */
  remove(key: string): Promise<void>;
  /** Delivery for the public content route. Null when invalid/missing. */
  deliver(key: string): Promise<StorageDelivery | null>;
  /** Deterministic public URL, or null when not served publicly. */
  publicUrl(key: string): string | null;
}

/** Minimal sender surface used by S3StorageService (easy to mock in tests). */
export interface S3Sender {
  send(command: unknown): Promise<unknown>;
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === 'NotFound' || e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404;
}

/**
 * Filesystem provider (development, Docker, E2E). Behavior is the historical
 * one, unchanged: bytes under MEDIA_DIR, same key validation, same semantics.
 */
export class LocalStorageService implements MediaStorage {
  private readonly root: string;

  constructor(root?: string) {
    this.root = resolve(root ?? process.env.MEDIA_DIR ?? 'storage');
    mkdirSync(this.root, { recursive: true });
  }

  async save(bytes: Buffer, ext: string, _contentType?: string): Promise<string> {
    void _contentType; // filesystem storage is content-type agnostic (by extension)
    const key = generateStorageKey(ext);
    const absolute = this.absolutePath(key);
    mkdirSync(dirname(absolute), { recursive: true });
    await writeFile(absolute, bytes);
    return key;
  }

  async read(key: string): Promise<Buffer | null> {
    const absolute = this.safePath(key);
    if (!absolute || !existsSync(absolute)) return null;
    try {
      return await readFile(absolute);
    } catch {
      return null;
    }
  }

  async exists(key: string): Promise<boolean> {
    const absolute = this.safePath(key);
    return absolute !== null && existsSync(absolute);
  }

  /** Local-only helper (not part of the cross-provider contract). */
  absolutePath(key: string): string {
    const safe = this.safePath(key);
    if (!safe) throw new Error('Invalid storage key.');
    return safe;
  }

  async deliver(key: string): Promise<StorageDelivery | null> {
    if (!(await this.exists(key))) return null;
    return { kind: 'file', absolutePath: this.absolutePath(key) };
  }

  publicUrl(_key: string): string | null {
    void _key; // local files are served by the API route, never by URL
    return null;
  }

  async remove(key: string): Promise<void> {
    const absolute = this.safePath(key);
    if (!absolute) return;
    await rm(absolute, { force: true });
  }

  /** Null when the key is malformed or escapes the storage root. */
  private safePath(key: string): string | null {
    if (!isValidStorageKey(key)) return null;
    const absolute = resolve(this.root, ...key.split('/'));
    if (absolute !== resolve(this.root) && !absolute.startsWith(resolve(this.root) + sep)) return null;
    return absolute;
  }
}

/**
 * S3-compatible provider (Tigris target). Uses the official AWS SDK for
 * Node.js pointed at a custom endpoint — the documented way to talk to
 * Tigris from existing S3 code. Credentials come from resolveStorageConfig
 * (backend env only) and are never logged here.
 *
 * Operations: PutObject (save), GetObject (read), HeadObject (exists),
 * DeleteObject (remove). No ListObjects: nothing in the application lists
 * the bucket, so no listing capability is wired (or needed) at all.
 */
export class S3StorageService implements MediaStorage {
  private readonly client: S3Sender;

  constructor(
    private readonly config: Extract<StorageConfig, { provider: 's3' }>,
    client?: S3Sender,
  ) {
    this.client =
      client ??
      new S3Client({
        region: config.region,
        endpoint: config.endpoint,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
      });
  }

  async save(bytes: Buffer, ext: string, contentType?: string): Promise<string> {
    const key = generateStorageKey(ext);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: bytes,
        ...(contentType ? { ContentType: contentType } : {}),
      }),
    );
    return key;
  }

  async read(key: string): Promise<Buffer | null> {
    if (!isValidStorageKey(key)) return null;
    try {
      const out = (await this.client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      )) as { Body?: { transformToByteArray: () => Promise<Uint8Array> } };
      if (!out.Body) return null;
      return Buffer.from(await out.Body.transformToByteArray());
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    if (!isValidStorageKey(key)) return false;
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      return true;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

  async deliver(key: string): Promise<StorageDelivery | null> {
    if (this.config.delivery === 'public-url') {
      const url = this.publicUrl(key);
      if (!url) return null;
      // Confirm existence (404 semantics of the legacy route) with one Head.
      return (await this.exists(key)) ? { kind: 'redirect', url } : null;
    }
    const bytes = await this.read(key);
    return bytes ? { kind: 'bytes', bytes } : null;
  }

  publicUrl(key: string): string | null {
    return publicObjectUrl(this.config, key);
  }

  async remove(key: string): Promise<void> {
    if (!isValidStorageKey(key)) return;
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }),
    );
  }
}

/**
 * Selects the provider from configuration. Throws a clear configuration
 * error when STORAGE_PROVIDER=s3 but the S3_* variables are incomplete —
 * there is intentionally no silent fallback to local storage.
 */
export function createStorageService(env: NodeJS.ProcessEnv = process.env): MediaStorage {
  const config = resolveStorageConfig(env);
  return config.provider === 's3' ? new S3StorageService(config) : new LocalStorageService(config.root);
}

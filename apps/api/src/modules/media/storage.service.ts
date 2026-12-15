import { mkdirSync, existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { generateStorageKey, resolveStorageConfig } from './storage-config';
import { S3StorageService } from './s3-storage.service';

/**
 * How a stored object is delivered to a client through the public
 * content route. Explicit and typed so consumers never branch on
 * provider names and never receive a filesystem path for a remote
 * object:
 * - `file`: local provider — serve this absolute path from disk.
 * - `bytes`: object-store provider — serve these bytes (fetched from
 *   the private bucket by the API).
 */
export type StorageDelivery =
  | { kind: 'file'; absolutePath: string }
  | { kind: 'bytes'; bytes: Buffer };

/** Storage contract shared by the local and S3-compatible providers. */
export interface MediaStorage {
  /** Stores bytes under a fresh server-generated key; returns the key. */
  save(bytes: Buffer, ext: string, contentType?: string): Promise<string>;
  /** Object bytes, or null when the key is invalid or the object is absent. */
  read(key: string): Promise<Buffer | null>;
  /** Whether an object exists under a valid key. Provider errors propagate. */
  exists(key: string): Promise<boolean>;
  /** Deletes by valid key. Invalid keys are a no-op. */
  remove(key: string): Promise<void>;
  /** Typed delivery for the public content route; null when absent/invalid. */
  deliver(key: string): Promise<StorageDelivery | null>;
}

/**
 * Filesystem storage behind an abstraction (F5). Development/E2E only
 * in production topologies: see storage-config.ts for provider rules.
 * Only opaque server-generated keys ever touch disk; client filenames
 * and paths are never used for storage.
 */
export class StorageService {
  private readonly root: string;

  constructor(root?: string) {
    this.root = resolve(root ?? process.env.MEDIA_DIR ?? 'storage');
    mkdirSync(this.root, { recursive: true });
  }

  /** Stores bytes under `<2-hex>/<uuid>.<ext>`; returns the opaque key. */
  async save(bytes: Buffer, ext: string): Promise<string> {
    // Always forward slashes in keys; absolutePath resolves per-OS below.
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

  absolutePath(key: string): string {
    const safe = this.safePath(key);
    if (!safe) throw new Error('Invalid storage key.');
    return safe;
  }

  async remove(key: string): Promise<void> {
    const absolute = this.safePath(key);
    if (!absolute) return;
    await rm(absolute, { force: true });
  }

  async exists(key: string): Promise<boolean> {
    const absolute = this.safePath(key);
    return absolute !== null && existsSync(absolute);
  }

  async deliver(key: string): Promise<StorageDelivery | null> {
    const absolute = this.safePath(key);
    if (!absolute || !existsSync(absolute)) return null;
    return { kind: 'file', absolutePath: absolute };
  }

  /** Null when the key is malformed or escapes the storage root. */
  private safePath(key: string): string | null {
    if (!/^[0-9a-f]{2}\/[0-9a-f-]{36}\.[a-z0-9]{3,5}$/.test(key)) return null;
    const absolute = resolve(this.root, ...key.split('/'));
    if (absolute !== resolve(this.root) && !absolute.startsWith(resolve(this.root) + sep)) return null;
    return absolute;
  }
}

/**
 * Provider selected by configuration at boot (see storage-config.ts).
 * Evaluating it at construction means an incomplete or production-
 * unsafe configuration fails API startup instead of degrading.
 */
export function createStorageService(env: NodeJS.ProcessEnv = process.env): MediaStorage {
  const config = resolveStorageConfig(env);
  return config.provider === 's3' ? new S3StorageService(config) : new StorageService(config.root);
}

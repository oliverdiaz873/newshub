import { publicObjectUrl, resolveStorageConfig } from './storage-config';

/** Public URL for a cover without ever exposing the storage key layout. */
export function publicApiUrl(): string {
  return (process.env.API_PUBLIC_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
}

/**
 * Cover URL rule (F5 + Fase 3):
 * - Legacy seeded keys are root-relative paths served by the storefront.
 * - With the S3 provider in `public-url` delivery mode, uploaded covers
 *   resolve DIRECTLY to their deterministic public object URL (served by the
 *   bucket, zero API bandwidth) — the media id route no longer needs to be hit.
 * - Otherwise (local provider, or S3 `proxy` delivery for a private bucket)
 *   uploaded keys resolve to the public media route on the API, as before.
 */
export function coverUrl(cover: { id: string; storageKey: string } | null): string {
  if (!cover) return '';
  if (cover.storageKey.startsWith('/')) return cover.storageKey;
  const publicUrl = publicObjectUrl(resolveStorageConfig(), cover.storageKey);
  return publicUrl ?? `${publicApiUrl()}/api/v1/media/${cover.id}/content`;
}

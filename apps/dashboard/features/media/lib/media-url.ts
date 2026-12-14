import { getApiBase } from '@/shared/api/config';

/**
 * Resolves media URLs for the dashboard without duplicating storefront assets.
 * Legacy seeded paths live in the storefront; uploaded media is served by the API.
 *
 * No localhost fallbacks: when the relevant public origin is not configured the
 * value is returned unchanged (a visibly broken URL) instead of silently
 * pointing at a developer machine. Production builds configure both
 * NEXT_PUBLIC_API_URL and NEXT_PUBLIC_STOREFRONT_URL explicitly.
 */
export function resolveMediaUrl(value: string): string {
  if (!value) return value;

  try {
    return new URL(value).toString();
  } catch {
    // Continue with the known service-relative URL rules below.
  }

  if (value.startsWith('/images/')) {
    const storefrontOrigin = process.env.NEXT_PUBLIC_STOREFRONT_URL?.trim().replace(/\/+$/, '');
    return storefrontOrigin ? `${storefrontOrigin}${value}` : value;
  }

  if (value.startsWith('/api/v1/')) {
    // Absolute API base -> its origin + path (unchanged behavior). Same-origin
    // relative base ("/api/v1") -> origin is "" so the value stays relative to
    // this dashboard origin (ready for the future same-origin proxy phase).
    const apiBase = getApiBase();
    const apiOrigin = apiBase.endsWith('/api/v1') ? apiBase.slice(0, -'/api/v1'.length) : apiBase;
    return `${apiOrigin}${value}`;
  }

  return value;
}

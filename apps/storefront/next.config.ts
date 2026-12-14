import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/**
 * Production build-time guard (Fase 1): `NEXT_PUBLIC_*` values are inlined by
 * Next at build time, so a production build without them would otherwise be
 * published silently against the local/demo data fallback. Fail the build
 * fast with an actionable message instead. Non-production builds (dev, E2E
 * dev servers, tests) keep the documented local fallback behavior. The
 * public site origin is validated where it is consumed
 * (src/shared/config/site.ts); here we only guard the API base.
 */
function assertProductionApiUrl() {
  if (process.env.NODE_ENV !== 'production') return;
  const raw = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (!raw) {
    throw new Error(
      '[config] NEXT_PUBLIC_API_URL is required for production builds. ' +
        'Set it in the build environment to the public API base ' +
        '(e.g. https://<api-domain>/api/v1) — see apps/storefront/.env.example. ' +
        'Refusing to build with the local/demo data fallback.',
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      '[config] NEXT_PUBLIC_API_URL must be an absolute http(s) URL ' +
        '(e.g. https://<api-domain>/api/v1) for production builds.',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      '[config] NEXT_PUBLIC_API_URL must use http or https for production builds.',
    );
  }
}

assertProductionApiUrl();

/**
 * Uploaded covers are served as absolute API URLs (see apps/api media
 * module); next/image requires an explicit remote pattern for those.
 * Derived from NEXT_PUBLIC_API_URL so no hostname is hardcoded; legacy
 * relative paths need no configuration. Production host comes from env.
 * The dev fallback applies when the variable is unavailable while this
 * config is evaluated (observed in `next dev`); production must set
 * NEXT_PUBLIC_API_URL explicitly.
 */
type RemotePattern = { protocol: 'http' | 'https'; hostname: string; port?: string; pathname: string };

function mediaRemotePatterns(): RemotePattern[] | undefined {
  const patterns: RemotePattern[] = [];
  try {
    const raw = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api/v1').trim();
    if (raw) {
      const url = new URL(raw);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        patterns.push({ protocol: url.protocol.replace(':', '') as 'http' | 'https', hostname: url.hostname, port: url.port || undefined, pathname: '/api/v1/media/**' });
      }
    }
  } catch {
    // No API pattern; production presence is already enforced by the guard above.
  }

  // Fase 3/6 (Tigris public-url mode): covers resolve to deterministic public
  // object URLs on the bucket's public host. Allow exactly that host — taken
  // from NEXT_PUBLIC_MEDIA_BASE_URL (must match the API's S3_PUBLIC_BASE_URL /
  // derived https://<bucket>.t3.tigrisbucket.io) — never a wildcard. Unset in
  // proxy delivery mode, where covers keep using the API pattern above.
  const mediaBaseRaw = process.env.NEXT_PUBLIC_MEDIA_BASE_URL?.trim();
  if (mediaBaseRaw) {
    let mediaUrl: URL;
    try {
      mediaUrl = new URL(mediaBaseRaw);
    } catch {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          '[config] NEXT_PUBLIC_MEDIA_BASE_URL must be an absolute HTTPS URL ' +
            '(e.g. https://<bucket>.t3.tigrisbucket.io) — see apps/storefront/.env.example.',
        );
      }
      mediaUrl = null as unknown as URL;
    }
    if (mediaUrl) {
      if (mediaUrl.protocol !== 'https:') {
        if (process.env.NODE_ENV === 'production') {
          throw new Error('[config] NEXT_PUBLIC_MEDIA_BASE_URL must use HTTPS in production.');
        }
      } else {
        patterns.push({
          protocol: 'https',
          hostname: mediaUrl.hostname,
          port: mediaUrl.port || undefined,
          pathname: '/**',
        });
      }
    }
  }

  return patterns.length > 0 ? patterns : undefined;
}

const mediaPattern = mediaRemotePatterns();

/**
 * Docker-local same-origin mode (Phase 2, spike-validated): only builds
 * that set NEXT_DOCKER_LOCAL_IMAGE_MODE=true (the local Docker images)
 * proxy /api/v1 to the internal API origin and allow the image optimizer
 * to fetch same-origin media. Native dev and Vercel/production builds
 * never set it, so their configuration and behavior are unchanged.
 */
const dockerLocalImageMode = process.env.NEXT_DOCKER_LOCAL_IMAGE_MODE === 'true';

const nextConfig: NextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  ...(dockerLocalImageMode
    ? {
        async rewrites() {
          return [{ source: '/api/v1/:path*', destination: `${process.env.API_INTERNAL_URL ?? 'http://api:3001/api/v1'}/:path*` }];
        },
      }
    : {}),
  ...(mediaPattern
    ? {
        images: {
          remotePatterns: mediaPattern,
          // Dev-only: the API upstream is localhost, which resolves to a
          // private IP blocked by the optimizer SSRF guard
          // (fetchExternalImage → E394 '"url" parameter is not allowed').
          // Production serves media from a public host, guard stays on.
          dangerouslyAllowLocalIP: process.env.NODE_ENV !== 'production' || dockerLocalImageMode,
        },
      }
    : {}),
};

export default withNextIntl(nextConfig);

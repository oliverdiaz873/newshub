import type { NextConfig } from 'next';

/**
 * Production build-time guard (Fase 1): `NEXT_PUBLIC_API_URL` is inlined at
 * build time and must be present for any production build — otherwise the
 * dashboard would silently talk to a developer's localhost API. Accepts an
 * absolute http(s) URL or a same-origin path such as `/api/v1` (reserved for
 * the future same-origin proxy phase; no rewrite is configured yet).
 * Non-production builds (dev, E2E dev servers, tests) are unaffected.
 */
function assertProductionApiUrl() {
  if (process.env.NODE_ENV !== 'production') return;
  const raw = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (!raw) {
    throw new Error(
      '[config] NEXT_PUBLIC_API_URL is required for production builds. ' +
        'Set it in the build environment to the public API base ' +
        '(e.g. https://<api-domain>/api/v1) or a same-origin path (/api/v1) — ' +
        'see apps/dashboard/.env.example. Refusing to build without it.',
    );
  }
  if (raw.startsWith('/')) {
    if (raw.startsWith('//')) {
      throw new Error(
        '[config] NEXT_PUBLIC_API_URL same-origin path must not be protocol-relative (//...).',
      );
    }
    return;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      '[config] NEXT_PUBLIC_API_URL must be an absolute http(s) URL or a ' +
        'same-origin path such as /api/v1 for production builds.',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      '[config] NEXT_PUBLIC_API_URL must use http or https for production builds.',
    );
  }
}

assertProductionApiUrl();

const nextConfig: NextConfig = {
  // Docker Phase 2: minimal standalone server for the container image.
  // Ignored by `next dev` and by Vercel's build pipeline.
  output: 'standalone',
  reactStrictMode: true,
  /**
   * H5 web audit: the admin dashboard must never be framed (clickjacking
   * on authenticated editorial actions) and responses must not be
   * MIME-sniffed. No CSP here: a wrong CSP breaks Next.js inline scripts
   * and dev HMR; the API already ships full helmet headers.
   */
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
    ];
  },
};

export default nextConfig;

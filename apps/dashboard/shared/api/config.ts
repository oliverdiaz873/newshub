/**
 * Dashboard runtime config.
 * API base comes from NEXT_PUBLIC_API_URL only (never hardcoded in UI).
 *
 * There is deliberately NO localhost fallback in any environment:
 * - Production builds fail fast in next.config.ts when it is missing, and
 *   getApiBase() throws a configuration error if a production bundle ever
 *   runs without it — so production can never silently call localhost.
 * - Local development sets it explicitly via `.env.local` (see .env.example).
 *
 * Accepted forms: an absolute http(s) URL (current direct-to-API setup) or a
 * same-origin path such as `/api/v1` (reserved for the future same-origin
 * proxy phase; no rewrite is configured yet).
 */
export function getApiBase(): string {
  const fromEnv = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      '[config] NEXT_PUBLIC_API_URL is required in production. ' +
        'Set it in the build environment to the public API base ' +
        '(e.g. https://<api-domain>/api/v1) or a same-origin path (/api/v1) — ' +
        'see apps/dashboard/.env.example.',
    );
  }
  return '';
}

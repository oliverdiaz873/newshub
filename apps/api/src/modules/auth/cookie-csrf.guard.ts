import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';

/**
 * CSRF protection for the cookie-authenticated endpoints (login, refresh,
 * logout — see AuthController). Bearer-authenticated requests are exempt:
 * an `Authorization` header is not an ambient credential, so it cannot be
 * ridden by a cross-site form/fetch. Everything else (cookie flow) must
 * prove a same-site, non-simple browser origin:
 *
 * - `Origin` header REQUIRED and strictly equal (scheme://host[:port]) to
 *   one explicitly configured first-party origin (DASHBOARD_URL /
 *   STOREFRONT_URL — the same allowlist as CORS). No wildcards, no `null`,
 *   no malformed origins, no defaults in production: an unconfigured
 *   production allowlist fails closed.
 * - Custom header `X-Requested-With: XMLHttpRequest` REQUIRED. A cross-site
 *   "simple request" (form POST) cannot set custom headers, and setting one
 *   cross-origin triggers a CORS preflight this CORS policy would reject —
 *   so this closes the simple-request bypass even if a future proxy mistake
 *   forwards a foreign Origin.
 *
 * Contexts:
 * - Production (NODE_ENV=production): Origin + custom header mandatory for
 *   cookie-mode requests. The legitimate flow is the Dashboard same-origin
 *   proxy on Vercel, whose Origin is the configured DASHBOARD_URL.
 * - Non-production: requests WITHOUT an Origin header (local dev tooling,
 *   API test suites, curl) are allowed — no ambient browser cookie is being
 *   ridden there. If an Origin IS present it must be allowlisted or a
 *   loopback origin (localhost/127.0.0.1/::1, any port — covers dashboard
 *   :3002 and E2E :3212) and carry the custom header.
 *
 * CORS remains a separate concern (browser read access); this guard is the
 * write protection and does not depend on preflights.
 */
export const CSRF_CUSTOM_HEADER = 'x-requested-with';
export const CSRF_CUSTOM_HEADER_VALUE = 'XMLHttpRequest';

function normalizedOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function configuredOrigins(isProduction: boolean): string[] {
  const fromEnv = [process.env.DASHBOARD_URL, process.env.STOREFRONT_URL]
    .map((v) => v?.trim().replace(/\/+$/, ''))
    .filter((v): v is string => Boolean(v))
    .map(normalizedOrigin)
    .filter((v): v is string => v !== null);
  if (isProduction) return fromEnv;
  // Development defaults mirror the CORS defaults in main.ts.
  return fromEnv.length > 0
    ? fromEnv
    : ['http://localhost:3212', 'http://localhost:3000'];
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
}

function forbidden(): ForbiddenException {
  return new ForbiddenException({
    code: 'csrf_failed',
    error: 'Forbidden',
    message: 'Cross-site request rejected.',
  });
}

@Injectable()
export class CookieCsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const headers = req.headers;

    // Bearer mode: not ambient-credential CSRF-exploitable.
    if (/^\s*Bearer\s+/i.test(headers.authorization ?? '')) return true;

    const isProduction = process.env.NODE_ENV === 'production';
    const origin = headers.origin;

    if (!origin) {
      // No Origin: only non-browser clients omit it outside production.
      if (isProduction) throw forbidden();
      return true;
    }

    const customHeaderRaw = headers[CSRF_CUSTOM_HEADER];
    const customHeaderOk =
      typeof customHeaderRaw === 'string' &&
      customHeaderRaw.trim().toLowerCase() === CSRF_CUSTOM_HEADER_VALUE.toLowerCase();
    if (!customHeaderOk) throw forbidden();

    const normalized = normalizedOrigin(origin);
    if (!normalized || origin === 'null' || normalized !== origin) throw forbidden();

    if (configuredOrigins(isProduction).includes(normalized)) return true;
    if (!isProduction && isLoopbackOrigin(normalized)) return true;
    throw forbidden();
  }
}

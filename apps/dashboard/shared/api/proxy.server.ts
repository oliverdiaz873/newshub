/**
 * Same-origin API proxy for the Dashboard (Fase 4).
 *
 * Why: the refresh cookie is SameSite=Lax, so browsers will not send it on
 * cross-site POSTs from `*.vercel.app` to `*.onrender.com`. With this proxy
 * the browser only ever talks to its own Dashboard origin (`/api/v1/...`,
 * NEXT_PUBLIC_API_URL=/api/v1) and Next.js forwards server-side to the API
 * (API_PROXY_TARGET, server-only). The cookie therefore stays same-site and
 * first-party on the Dashboard host — no third-party cookies, no shared
 * Domain attribute, no SameSite=None.
 *
 * Safety properties:
 * - The upstream origin comes EXCLUSIVELY from validated server config.
 *   The client can never choose the destination host (no open proxy).
 * - Path segments are validated (no empty, `.` or `..` segments, no encoded
 *   separators smuggled inside a segment) before joining under `/api/v1`.
 * - Request headers are allowlisted (content-type, authorization, cookie,
 *   origin, accept, accept-language, x-requested-with). Hop-by-hop headers
 *   (host, connection, content-length, transfer-encoding, te, trailer,
 *   upgrade, proxy-*) are dropped and rebuilt by fetch itself. The client's
 *   X-Forwarded-For is reduced to its first, format-validated entry so the
 *   API's rate limiter can distinguish end users behind this proxy and the
 *   Render load balancer (the one trusted hop API-side); X-Forwarded-Host
 *   and X-Forwarded-Proto are never forwarded or trusted.
 * - Response headers are allowlisted, with Set-Cookie preserved verbatim
 *   (each cookie separately). Status codes and bodies stream through
 *   unbuffered; request bodies are buffered in memory (bounded in practice
 *   by the API's own 5 MB upload limit).
 * - Upstream failures surface as generic 502/503/504 problem bodies — the
 *   upstream origin and internal error details are never exposed or logged
 *   here (no tokens/cookies are ever logged).
 *
 * This module intentionally uses only erasable TypeScript syntax so the
 * companion node:test suite can import it directly (`proxy.test.ts`).
 */

export class ProxyConfigError extends Error {}
export class InvalidProxyPathError extends Error {}

/** Environment bag (NodeJS.ProcessEnv is assignable to this). */
export type ProxyEnv = Partial<Record<string, string>>;

export interface ProxyDeps {
  fetchImpl?: typeof fetch;
  env?: ProxyEnv;
  /** Abort upstream requests after this long. Default covers Render Free
   * cold-start spin-up (~1 min): 120 s, well inside Vercel's function cap. */
  timeoutMs?: number;
}

export const DEFAULT_PROXY_TIMEOUT_MS = 120000;

const REQUEST_HEADERS_ALLOWLIST = [
  'content-type',
  'authorization',
  'cookie',
  'origin',
  'accept',
  'accept-language',
  'x-requested-with',
] as const;

const RESPONSE_HEADERS_ALLOWLIST = [
  'content-type',
  'cache-control',
  'etag',
  'last-modified',
  'expires',
  'vary',
  'location',
  'cross-origin-resource-policy',
] as const;

export function resolveProxyTarget(env: ProxyEnv = process.env): URL {
  const raw = env.API_PROXY_TARGET?.trim();
  if (!raw) {
    throw new ProxyConfigError(
      '[config] API_PROXY_TARGET is required for the Dashboard API proxy. ' +
        'Set it server-side to the API origin (e.g. https://<api-domain>) — ' +
        'see apps/dashboard/.env.example.',
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProxyConfigError(
      '[config] API_PROXY_TARGET must be an absolute http(s) origin (e.g. https://<api-domain>).',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProxyConfigError('[config] API_PROXY_TARGET must use http or https.');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new ProxyConfigError(
      '[config] API_PROXY_TARGET must be an origin without a path (the proxy appends /api/v1 itself).',
    );
  }
  return url;
}

export function buildUpstreamUrl(target: URL, segments: readonly string[], search: string): URL {
  for (const segment of segments) {
    if (
      !segment ||
      segment === '.' ||
      segment === '..' ||
      segment.includes('/') ||
      segment.includes('\\')
    ) {
      throw new InvalidProxyPathError(`Invalid API proxy path segment: ${JSON.stringify(segment)}`);
    }
  }
  const path = segments.length > 0 ? `/api/v1/${segments.map(encodeURIComponent).join('/')}` : '/api/v1';
  const url = new URL(path, target);
  url.search = search;
  return url;
}

/** First entry of X-Forwarded-For, only when it looks like a single IP literal. */
function sanitizedForwardedFor(headers: Headers): string | null {
  const raw = headers.get('x-forwarded-for');
  if (!raw) return null;
  const first = raw.split(',')[0]?.trim() ?? '';
  return /^[0-9a-fA-F:.]{2,45}$/.test(first) ? first : null;
}

export function filterRequestHeaders(incoming: Headers): Headers {
  const out = new Headers();
  for (const name of REQUEST_HEADERS_ALLOWLIST) {
    const value = incoming.get(name);
    if (value !== null) out.set(name, value);
  }
  const forwardedFor = sanitizedForwardedFor(incoming);
  if (forwardedFor) out.set('x-forwarded-for', forwardedFor);
  return out;
}

export function filterResponseHeaders(incoming: Headers): Headers {
  const out = new Headers();
  for (const name of RESPONSE_HEADERS_ALLOWLIST) {
    const value = incoming.get(name);
    if (value !== null) out.set(name, value);
  }
  const maybeCookies = incoming as Headers & { getSetCookie?: () => string[] };
  const cookies =
    typeof maybeCookies.getSetCookie === 'function'
      ? maybeCookies.getSetCookie()
      : incoming.get('set-cookie')
        ? [incoming.get('set-cookie') as string]
        : [];
  for (const cookie of cookies) out.append('set-cookie', cookie);
  return out;
}

function problemResponse(status: number, code: string, title: string, detail: string): Response {
  return new Response(
    JSON.stringify({
      type: `https://newshub.local/problems/${code.replace(/_/g, '-')}`,
      title,
      status,
      code,
      detail,
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}

export async function proxyApiRequest(
  request: Request,
  segments: readonly string[],
  deps: ProxyDeps = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;

  let target: URL;
  try {
    target = resolveProxyTarget(env);
  } catch (error) {
    if (error instanceof ProxyConfigError) {
      return problemResponse(503, 'proxy_not_configured', 'Service Unavailable', 'API proxy is not configured.');
    }
    throw error;
  }

  let upstreamUrl: URL;
  try {
    upstreamUrl = buildUpstreamUrl(target, segments, new URL(request.url).search);
  } catch (error) {
    if (error instanceof InvalidProxyPathError) {
      return problemResponse(404, 'not_found', 'Not Found', 'API route not found.');
    }
    throw error;
  }

  const method = request.method.toUpperCase();
  const init: RequestInit = {
    method,
    headers: filterRequestHeaders(request.headers),
    redirect: 'manual',
  };
  if (method !== 'GET' && method !== 'HEAD') {
    const body = await request.arrayBuffer();
    if (body.byteLength > 0) init.body = new Uint8Array(body);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_PROXY_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await fetchImpl(upstreamUrl, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return problemResponse(504, 'upstream_timeout', 'Gateway Timeout', 'The API did not respond in time.');
    }
    return problemResponse(502, 'upstream_unavailable', 'Bad Gateway', 'The API could not be reached.');
  } finally {
    clearTimeout(timeout);
  }

  const bodyless = upstream.status === 204 || upstream.status === 205 || upstream.status === 304 || !upstream.body;
  return new Response(bodyless ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: filterResponseHeaders(upstream.headers),
  });
}

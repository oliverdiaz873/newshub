import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildUpstreamUrl,
  proxyApiRequest,
  resolveProxyTarget,
  type ProxyDeps,
} from './proxy.server.ts';

const ENV = { API_PROXY_TARGET: 'https://api.example.com' };

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function mockFetch(response: () => Response | Promise<Response>) {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response();
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function depsWith(fetchImpl: typeof fetch, over: Partial<ProxyDeps> = {}): ProxyDeps {
  return { fetchImpl, env: ENV, timeoutMs: 1000, ...over };
}

function makeRequest(method: string, url: string, init: RequestInit = {}): Request {
  return new Request(url, { method, ...init });
}

describe('resolveProxyTarget', () => {
  it('requires a server-side API_PROXY_TARGET', () => {
    assert.throws(() => resolveProxyTarget({}), /API_PROXY_TARGET is required/);
  });

  it('rejects non-absolute and path-bearing targets', () => {
    assert.throws(() => resolveProxyTarget({ API_PROXY_TARGET: 'api.example.com' }), /absolute/);
    assert.throws(
      () => resolveProxyTarget({ API_PROXY_TARGET: 'https://api.example.com/api/v1' }),
      /without a path/,
    );
  });
});

describe('buildUpstreamUrl', () => {
  it('joins segments under /api/v1 and preserves the query string', () => {
    const target = resolveProxyTarget(ENV);
    const url = buildUpstreamUrl(target, ['articles', 'a b'], '?q=x%20y&page=2');
    assert.equal(url.href, 'https://api.example.com/api/v1/articles/a%20b?q=x%20y&page=2');
  });

  it('rejects traversal and separator-smuggling segments', () => {
    const target = resolveProxyTarget(ENV);
    for (const bad of [['..'], ['.'], [''], ['a/b'], ['a\\b'], ['http://evil.example']]) {
      assert.throws(() => buildUpstreamUrl(target, bad, ''));
    }
  });
});

describe('proxyApiRequest', () => {
  it('forwards every app method to the configured upstream only', async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response('{}', { status: 200 }));
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await proxyApiRequest(
        makeRequest(method, 'https://dashboard.example/api/v1/articles'),
        ['articles'],
        depsWith(fetchImpl),
      );
      assert.equal(res.status, 200);
    }
    assert.deepEqual(
      calls.map((c) => c.init.method),
      ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    );
    assert.ok(calls.every((c) => c.url.startsWith('https://api.example.com/api/v1/articles')));
  });

  it('preserves query, JSON body, content-type and auth/cookie headers', async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response('{"ok":true}', { status: 201 }));
    const res = await proxyApiRequest(
      makeRequest('POST', 'https://dash.example/api/v1/auth/login?next=%2Farticles', {
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer token-1',
          cookie: 'nh_refresh=abc',
          origin: 'https://dash.example',
          'x-requested-with': 'XMLHttpRequest',
        },
        body: JSON.stringify({ email: 'a@b.c', password: 'pw' }),
      }),
      ['auth', 'login'],
      depsWith(fetchImpl),
    );

    assert.equal(res.status, 201);
    assert.equal(calls[0].url, 'https://api.example.com/api/v1/auth/login?next=%2Farticles');
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('authorization'), 'Bearer token-1');
    assert.equal(headers.get('cookie'), 'nh_refresh=abc');
    assert.equal(headers.get('origin'), 'https://dash.example');
    assert.equal(headers.get('x-requested-with'), 'XMLHttpRequest');
    const sentBody = new TextDecoder().decode(calls[0].init.body as Uint8Array);
    assert.equal(sentBody, JSON.stringify({ email: 'a@b.c', password: 'pw' }));
    assert.deepEqual(await res.json(), { ok: true });
  });

  it('preserves Set-Cookie headers from the upstream response', async () => {
    const { fetchImpl } = mockFetch(() => {
      const headers = new Headers({ 'content-type': 'application/json' });
      headers.append('set-cookie', 'nh_refresh=one; HttpOnly; Path=/api/v1/auth');
      headers.append('set-cookie', 'other=two; HttpOnly; Path=/api/v1/auth');
      return new Response('{}', { status: 200, headers });
    });
    const res = await proxyApiRequest(
      makeRequest('POST', 'https://dash.example/api/v1/auth/refresh'),
      ['auth', 'refresh'],
      depsWith(fetchImpl),
    );
    const cookies = (res.headers as Headers & { getSetCookie: () => string[] }).getSetCookie();
    assert.equal(cookies.length, 2);
    assert.match(cookies[0], /nh_refresh=one/);
  });

  it('passes through 401/403/500 statuses with bodies intact', async () => {
    for (const status of [401, 403, 500]) {
      const { fetchImpl } = mockFetch(
        () => new Response(JSON.stringify({ code: 'x' }), { status }),
      );
      const res = await proxyApiRequest(
        makeRequest('GET', 'https://dash.example/api/v1/me'),
        ['me'],
        depsWith(fetchImpl),
      );
      assert.equal(res.status, status);
      assert.deepEqual(await res.json(), { code: 'x' });
    }
  });

  it('handles empty 204 responses', async () => {
    const { fetchImpl } = mockFetch(() => new Response(null, { status: 204 }));
    const res = await proxyApiRequest(
      makeRequest('POST', 'https://dash.example/api/v1/auth/logout'),
      ['auth', 'logout'],
      depsWith(fetchImpl),
    );
    assert.equal(res.status, 204);
    assert.equal(await res.text(), '');
  });

  it('drops hop-by-hop and spoofable headers, keeps sanitized X-Forwarded-For', async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response('{}'));
    await proxyApiRequest(
      makeRequest('GET', 'https://dash.example/api/v1/articles', {
        headers: {
          connection: 'keep-alive',
          host: 'evil.example',
          'x-forwarded-host': 'evil.example',
          'x-forwarded-proto': 'http',
          'x-forwarded-for': '203.0.113.7, 10.0.0.1',
        },
      }),
      ['articles'],
      depsWith(fetchImpl),
    );
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get('connection'), null);
    assert.equal(headers.get('host'), null);
    assert.equal(headers.get('x-forwarded-host'), null);
    assert.equal(headers.get('x-forwarded-proto'), null);
    assert.equal(headers.get('x-forwarded-for'), '203.0.113.7');
    // The destination never comes from the client: still the configured API.
    assert.match(calls[0].url, /^https:\/\/api\.example\.com\//);
  });

  it('maps upstream timeout to 504 and unreachable upstream to 502, without leaking internals', async () => {
    const hanging = (async (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })) as unknown as typeof fetch;
    const timedOut = await proxyApiRequest(
      makeRequest('GET', 'https://dash.example/api/v1/articles'),
      ['articles'],
      depsWith(hanging, { timeoutMs: 10 }),
    );
    assert.equal(timedOut.status, 504);

    const down = mockFetch(() => {
      throw new TypeError('fetch failed (internal detail: api.example.com exploded)');
    });
    const res = await proxyApiRequest(
      makeRequest('GET', 'https://dash.example/api/v1/articles'),
      ['articles'],
      depsWith(down.fetchImpl),
    );
    assert.equal(res.status, 502);
    const bodyText = await res.text();
    assert.ok(!bodyText.includes('api.example.com'));
    assert.ok(!bodyText.includes('exploded'));
  });

  it('returns 503 when API_PROXY_TARGET is not configured (fetch never called)', async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response('{}'));
    const res = await proxyApiRequest(
      makeRequest('GET', 'https://dash.example/api/v1/articles'),
      ['articles'],
      { fetchImpl, env: {}, timeoutMs: 1000 },
    );
    assert.equal(res.status, 503);
    assert.equal(calls.length, 0);
  });

  it('returns 404 for invalid path segments without calling upstream', async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response('{}'));
    const res = await proxyApiRequest(
      makeRequest('GET', 'https://dash.example/api/v1/%2e%2e/etc'),
      ['..', 'etc'],
      depsWith(fetchImpl),
    );
    assert.equal(res.status, 404);
    assert.equal(calls.length, 0);
  });

  it('forwards the refresh cookie upstream on POST /auth/refresh', async () => {
    const { fetchImpl, calls } = mockFetch(() => new Response('{}', { status: 200 }));
    const res = await proxyApiRequest(
      makeRequest('POST', 'https://dash.example/api/v1/auth/refresh', {
        headers: {
          cookie: 'nh_refresh=refresh-token-1',
          origin: 'https://dash.example',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
      ['auth', 'refresh'],
      depsWith(fetchImpl),
    );
    assert.equal(res.status, 200);
    assert.equal(calls[0].url, 'https://api.example.com/api/v1/auth/refresh');
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get('cookie'), 'nh_refresh=refresh-token-1');
    assert.equal(headers.get('origin'), 'https://dash.example');
    assert.equal(headers.get('x-requested-with'), 'XMLHttpRequest');
  });

  it('forwards Authorization, Origin and CSRF headers on authenticated GET requests', async () => {
    const payload = JSON.stringify({ data: [], meta: { total: 0 } });
    const { fetchImpl, calls } = mockFetch(() => new Response(payload, { status: 200 }));
    const res = await proxyApiRequest(
      makeRequest('GET', 'https://dash.example/api/v1/editorial/opinions?locale=es&limit=20&page=1', {
        headers: {
          authorization: 'Bearer access-1',
          origin: 'https://dash.example',
          'x-requested-with': 'XMLHttpRequest',
          accept: 'application/json',
        },
      }),
      ['editorial', 'opinions'],
      depsWith(fetchImpl),
    );
    assert.equal(res.status, 200);
    assert.equal(
      calls[0].url,
      'https://api.example.com/api/v1/editorial/opinions?locale=es&limit=20&page=1',
    );
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get('authorization'), 'Bearer access-1');
    assert.equal(headers.get('origin'), 'https://dash.example');
    assert.equal(headers.get('x-requested-with'), 'XMLHttpRequest');
    assert.deepEqual(await res.json(), JSON.parse(payload));
  });
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

// Regression guard for the production login failure: the API's
// CookieCsrfGuard requires `X-Requested-With: XMLHttpRequest` on every
// cookie-authenticated call (login/refresh/logout) and on apiFetch.
// The dashboard has no React component test harness, so this asserts the
// four call sites in auth.tsx apply the shared CSRF_HEADERS constant;
// proxy forwarding of the header itself is covered by proxy.test.ts.
const source = readFileSync(new URL('./auth.tsx', import.meta.url), 'utf8');

describe('auth CSRF header wiring', () => {
  it('defines the CSRF header constant once', () => {
    assert.match(
      source,
      /const CSRF_HEADERS = \{ 'X-Requested-With': 'XMLHttpRequest' \} as const;/,
    );
  });

  it('sends the header on tryRefresh (POST /auth/refresh)', () => {
    assert.match(
      source,
      /fetch\(`\$\{API_BASE\}\/auth\/refresh`, \{[\s\S]*?headers: \{ \.\.\.CSRF_HEADERS \}/,
    );
  });

  it('sends the header on login while preserving Content-Type', () => {
    assert.match(
      source,
      /headers: \{ 'Content-Type': 'application\/json', \.\.\.CSRF_HEADERS \}/,
    );
  });

  it('sends the header on logout', () => {
    assert.match(
      source,
      /fetch\(`\$\{API_BASE\}\/auth\/logout`, \{[\s\S]*?headers: \{ \.\.\.CSRF_HEADERS \}/,
    );
  });

  it('sets the header in apiFetch without dropping caller headers', () => {
    assert.match(
      source,
      /headers\.set\('X-Requested-With', CSRF_HEADERS\['X-Requested-With'\]\);/,
    );
    // Caller headers are still adopted first (no header loss from init).
    assert.match(source, /const headers = new Headers\(init\.headers\);/);
  });

  it('applies the spread form exactly three times (refresh, login, logout)', () => {
    const spreads = source.match(/\.\.\.CSRF_HEADERS/g) ?? [];
    assert.equal(spreads.length, 3);
  });
});

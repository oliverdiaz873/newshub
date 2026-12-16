import type { ExecutionContext } from '@nestjs/common';
import { CookieCsrfGuard } from './cookie-csrf.guard';

const DASHBOARD_PROD = 'https://dashboard.example.vercel.app';

function ctxWith(headers: Record<string, string | undefined>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers }),
    }),
  } as unknown as ExecutionContext;
}

describe('CookieCsrfGuard', () => {
  const guard = new CookieCsrfGuard();
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {
      NODE_ENV: process.env.NODE_ENV,
      DASHBOARD_URL: process.env.DASHBOARD_URL,
      STOREFRONT_URL: process.env.STOREFRONT_URL,
    };
    process.env.DASHBOARD_URL = DASHBOARD_PROD;
    process.env.STOREFRONT_URL = 'https://storefront.example.vercel.app';
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const allowed = (headers: Record<string, string | undefined>) => () =>
    guard.canActivate(ctxWith(headers));

  describe('in production', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
    });

    it('allows the configured dashboard origin with the custom header', () => {
      expect(
        allowed({ origin: DASHBOARD_PROD, 'x-requested-with': 'XMLHttpRequest' }),
      ).not.toThrow();
    });

    it('rejects a non-configured origin', () => {
      expect(() =>
        guard.canActivate(ctxWith({ origin: 'https://evil.example', 'x-requested-with': 'XMLHttpRequest' })),
      ).toThrow(/Cross-site request rejected/);
    });

    it('rejects a missing origin', () => {
      expect(() => guard.canActivate(ctxWith({ 'x-requested-with': 'XMLHttpRequest' }))).toThrow(
        /Cross-site/,
      );
    });

    it('rejects the opaque "null" origin', () => {
      expect(() =>
        guard.canActivate(ctxWith({ origin: 'null', 'x-requested-with': 'XMLHttpRequest' })),
      ).toThrow(/Cross-site/);
    });

    it('rejects malformed origins', () => {
      expect(() =>
        guard.canActivate(ctxWith({ origin: 'not a url', 'x-requested-with': 'XMLHttpRequest' })),
      ).toThrow(/Cross-site/);
    });

    it('rejects a missing custom header even from an allowed origin', () => {
      expect(() => guard.canActivate(ctxWith({ origin: DASHBOARD_PROD }))).toThrow(/Cross-site/);
    });

    it('exempts Bearer-authenticated requests (no ambient credential)', () => {
      expect(() =>
        guard.canActivate(ctxWith({ authorization: 'Bearer some-token' })),
      ).not.toThrow();
    });

    it('fails closed when no origin is configured', () => {
      delete process.env.DASHBOARD_URL;
      delete process.env.STOREFRONT_URL;
      expect(() =>
        guard.canActivate(
          ctxWith({ origin: DASHBOARD_PROD, 'x-requested-with': 'XMLHttpRequest' }),
        ),
      ).toThrow(/Cross-site/);
    });
  });

  describe('outside production', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
    });

    it('allows non-browser requests without an Origin header', () => {
      expect(() => guard.canActivate(ctxWith({}))).not.toThrow();
    });

    it('allows loopback origins with the custom header (dev :3002, E2E :3212)', () => {
      expect(() =>
        guard.canActivate(
          ctxWith({ origin: 'http://localhost:3002', 'x-requested-with': 'XMLHttpRequest' }),
        ),
      ).not.toThrow();
      expect(() =>
        guard.canActivate(
          ctxWith({ origin: 'http://localhost:3212', 'x-requested-with': 'XMLHttpRequest' }),
        ),
      ).not.toThrow();
    });

    it('rejects a present-but-foreign origin', () => {
      expect(() =>
        guard.canActivate(
          ctxWith({ origin: 'https://evil.example', 'x-requested-with': 'XMLHttpRequest' }),
        ),
      ).toThrow(/Cross-site/);
    });
  });
});

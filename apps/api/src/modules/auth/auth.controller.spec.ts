import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthController } from './auth.controller';
import { CookieCsrfGuard } from './cookie-csrf.guard';

describe('AuthController refresh cookie', () => {
  let savedNodeEnv: string | undefined;

  beforeEach(() => {
    savedNodeEnv = process.env.NODE_ENV;
  });

  afterEach(() => {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
  });

  function makeController() {
    const auth = {
      login: jest.fn(async () => ({
        accessToken: 'access',
        refreshToken: 'refresh-value',
        user: { id: 'u1', email: 'a@b.c', displayName: 'A', role: 'admin' },
      })),
      refresh: jest.fn(async () => ({
        accessToken: 'access-2',
        refreshToken: 'refresh-value-2',
        user: { id: 'u1', email: 'a@b.c', displayName: 'A', role: 'admin' },
      })),
      logout: jest.fn(async () => undefined),
    };
    return { controller: new AuthController(auth as never), auth };
  }

  it('sets HttpOnly, host-only, path-scoped cookie; Secure follows production', async () => {
    const { controller } = makeController();

    process.env.NODE_ENV = 'production';
    const prodRes = { cookie: jest.fn(), clearCookie: jest.fn() };
    await controller.login({ email: 'a@b.c', password: 'x' } as never, prodRes as never);
    expect(prodRes.cookie).toHaveBeenCalledWith('nh_refresh', 'refresh-value', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api/v1/auth',
      maxAge: expect.any(Number),
    });
    // Host-only: Express must never receive a Domain attribute.
    expect(prodRes.cookie.mock.calls[0][2]).not.toHaveProperty('domain');

    process.env.NODE_ENV = 'development';
    const devRes = { cookie: jest.fn(), clearCookie: jest.fn() };
    await controller.login({ email: 'a@b.c', password: 'x' } as never, devRes as never);
    expect(devRes.cookie.mock.calls[0][2]).toMatchObject({ secure: false, sameSite: 'lax' });
  });

  it('clearCookie replicates the creation attributes exactly (minus Max-Age)', async () => {
    process.env.NODE_ENV = 'production';
    const { controller } = makeController();
    const res = { cookie: jest.fn(), clearCookie: jest.fn() };

    await controller.login({ email: 'a@b.c', password: 'x' } as never, res as never);
    const setOptions = { ...res.cookie.mock.calls[0][2] };
    delete setOptions.maxAge;

    await controller.logout({ cookies: { nh_refresh: 'refresh-value' } } as never, res as never);
    expect(res.clearCookie).toHaveBeenCalledWith('nh_refresh', setOptions);
  });

  it('guards login, refresh and logout with CookieCsrfGuard (not /me)', () => {
    for (const handler of ['login', 'refresh', 'logout'] as const) {
      const guards = Reflect.getMetadata(GUARDS_METADATA, AuthController.prototype[handler]);
      expect(guards).toContain(CookieCsrfGuard);
    }
    const meGuards = Reflect.getMetadata(GUARDS_METADATA, AuthController.prototype.me) ?? [];
    expect(meGuards).not.toContain(CookieCsrfGuard);
  });
});

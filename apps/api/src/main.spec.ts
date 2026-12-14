import { configureTrustProxy, resolvePort } from './main';

describe('configureTrustProxy (TRUST_PROXY gate)', () => {
  const original = process.env.TRUST_PROXY;

  afterEach(() => {
    if (original === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = original;
  });

  function fakeExpress() {
    const calls: Array<[string, unknown]> = [];
    return {
      calls,
      getInstance: () => ({
        set: (key: string, value: unknown) => {
          calls.push([key, value]);
        },
      }),
    };
  }

  it('does not trust any proxy by default (native/direct behavior)', () => {
    delete process.env.TRUST_PROXY;
    const fake = fakeExpress();
    expect(configureTrustProxy(fake.getInstance)).toBe(false);
    expect(fake.calls).toEqual([]);
  });

  it.each(['1', 'yes', 'TRUE', ' true '])('does not enable trust for TRUST_PROXY=%j', (value) => {
    process.env.TRUST_PROXY = value;
    const fake = fakeExpress();
    expect(configureTrustProxy(fake.getInstance)).toBe(false);
    expect(fake.calls).toEqual([]);
  });

  it('trusts exactly one hop when TRUST_PROXY=true', () => {
    process.env.TRUST_PROXY = 'true';
    const fake = fakeExpress();
    expect(configureTrustProxy(fake.getInstance)).toBe(true);
    expect(fake.calls).toEqual([['trust proxy', 1]]);
  });
});

describe('resolvePort (Render dynamic PORT)', () => {
  it('defaults to 3001 when PORT is unset (local dev / compose)', () => {
    expect(resolvePort({})).toBe(3001);
    expect(resolvePort({ PORT: '  ' })).toBe(3001);
  });

  it('uses the platform-assigned PORT when present', () => {
    expect(resolvePort({ PORT: '10000' })).toBe(10000);
    expect(resolvePort({ PORT: ' 8080 ' })).toBe(8080);
  });

  it.each(['abc', '0', '65536', '12.5', '-1', '80/tcp'])(
    'fails fast for invalid PORT=%j',
    (value) => {
      expect(() => resolvePort({ PORT: value })).toThrow(/PORT must be an integer/);
    },
  );
});

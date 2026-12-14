import { assertSeedAllowed, describeSeedTarget } from './seed-guard';

describe('seed guard (M9)', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevFlag = process.env.ALLOW_DESTRUCTIVE_SEED;

  afterEach(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevFlag === undefined) delete process.env.ALLOW_DESTRUCTIVE_SEED;
    else process.env.ALLOW_DESTRUCTIVE_SEED = prevFlag;
  });

  it('refuses production without the explicit flag', () => {
    expect(() =>
      assertSeedAllowed({ NODE_ENV: 'production' } as NodeJS.ProcessEnv),
    ).toThrow(/ALLOW_DESTRUCTIVE_SEED=true/);
  });

  it.each([['1'], ['yes'], ['TRUE'], ['']])(
    'refuses production with non-exact flag %p',
    (flag) => {
      expect(() =>
        assertSeedAllowed({ NODE_ENV: 'production', ALLOW_DESTRUCTIVE_SEED: flag } as NodeJS.ProcessEnv),
      ).toThrow();
    },
  );

  it('allows production with the exact flag', () => {
    expect(() =>
      assertSeedAllowed({ NODE_ENV: 'production', ALLOW_DESTRUCTIVE_SEED: 'true' } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });

  it.each([[undefined], ['development'], ['test']])('allows NODE_ENV=%p without flag', (env) => {
    expect(() =>
      assertSeedAllowed({ NODE_ENV: env } as unknown as NodeJS.ProcessEnv),
    ).not.toThrow();
  });

  it('refuses Neon/production hosts even outside production NODE_ENV', () => {
    for (const url of [
      'postgresql://u:p@ep-dawn-sunset-aqvyjlzr.c-8.us-east-1.aws.neon.tech/neondb',
      'postgresql://u:p@ep-dawn-sunset-aqvyjlzr-pooler.c-8.us-east-1.aws.neon.tech/neondb',
      'postgresql://u:p@ep-muddy-cell-aqudarxc.c-8.us-east-1.aws.neon.tech/neondb',
      'postgresql://u:p@db.example.com:5432/newshub_dev',
    ]) {
      expect(() =>
        assertSeedAllowed({
          NODE_ENV: 'development',
          ALLOW_DESTRUCTIVE_SEED: 'true',
          DATABASE_URL: url,
        } as NodeJS.ProcessEnv),
      ).toThrow(/non-local/);
    }
  });

  it('refuses non-local hosts even with the production flag set', () => {
    expect(() =>
      assertSeedAllowed({
        NODE_ENV: 'production',
        ALLOW_DESTRUCTIVE_SEED: 'true',
        DATABASE_URL:
          'postgresql://u:p@ep-dawn-sunset-aqvyjlzr.c-8.us-east-1.aws.neon.tech/neondb',
      } as NodeJS.ProcessEnv),
    ).toThrow(/non-local/);
  });

  it.each([
    'postgresql://u:p@localhost:5433/newshub_e2e',
    'postgresql://u:p@127.0.0.1:5432/newshub_dev',
    'postgresql://u:p@postgres:5432/newshub_dev',
    'postgresql://u:p@host.docker.internal:5432/newshub_dev',
  ])('allows local seed target %s', (url) => {
    expect(() =>
      assertSeedAllowed({
        NODE_ENV: 'development',
        DATABASE_URL: url,
      } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });

  it('refuses an unparseable DATABASE_URL', () => {
    expect(() =>
      assertSeedAllowed({
        NODE_ENV: 'development',
        DATABASE_URL: 'not a url',
      } as NodeJS.ProcessEnv),
    ).toThrow(/not a valid URL/);
  });

  it('redacts credentials from the target summary', () => {
    expect(describeSeedTarget('postgresql://user:secret@localhost:5433/newshub_e2e')).toBe(
      'postgresql://localhost:5433/newshub_e2e',
    );
    expect(describeSeedTarget(undefined)).toBe('(DATABASE_URL unset)');
    expect(describeSeedTarget('not a url')).toBe('(unparseable DATABASE_URL)');
  });
});

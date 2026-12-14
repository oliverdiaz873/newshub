import {
  BOOTSTRAP_PRODUCTION_HOST,
  parseBootstrapConfig,
} from './bootstrap-admin-guard';
import { runBootstrap, type BootstrapClient } from '../../scripts/bootstrap-admin';
import { verifyPassword } from '../modules/auth/password';

const VALID_PASSWORD = 'correct-horse-battery';
const VALID_URL = `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}/neondb?sslmode=require`;

function validEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: VALID_URL,
    CONFIRM_BOOTSTRAP_ADMIN: 'CREATE_FIRST_ADMIN',
    ADMIN_EMAIL: '  Operator@Example.COM ',
    ADMIN_DISPLAY_NAME: '  Site Operator ',
    ADMIN_PASSWORD: VALID_PASSWORD,
    ...overrides,
  } as NodeJS.ProcessEnv;
}

describe('bootstrap admin guard: environment gates', () => {
  it('accepts the exact production direct target and normalizes identity fields', () => {
    const config = parseBootstrapConfig(validEnv());
    expect(config.host).toBe(BOOTSTRAP_PRODUCTION_HOST);
    expect(config.databaseName).toBe('neondb');
    expect(config.email).toBe('operator@example.com');
    expect(config.displayName).toBe('Site Operator');
  });

  it.each([undefined, '', 'yes', 'true', 'create_first_admin'])(
    'refuses wrong/missing confirmation %p',
    (confirm) => {
      expect(() =>
        parseBootstrapConfig(
          validEnv({ CONFIRM_BOOTSTRAP_ADMIN: confirm } as NodeJS.ProcessEnv),
        ),
      ).toThrow(/CONFIRM_BOOTSTRAP_ADMIN/);
    },
  );

  it.each([
    ['pooled production host', `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST.replace('.c-8.', '-pooler.c-8.')}/neondb`],
    ['validation branch host', 'postgresql://svc:s3cret-value@ep-muddy-cell-aqudarxc.c-8.us-east-1.aws.neon.tech/neondb'],
    ['localhost', 'postgresql://svc:s3cret-value@localhost:5432/neondb'],
    ['unknown remote host', 'postgresql://svc:s3cret-value@db.example.com:5432/neondb'],
  ])('refuses non-direct-production target: %s', (_label, url) => {
    expect(() => parseBootstrapConfig(validEnv({ DATABASE_URL: url }))).toThrow();
  });

  it('refuses the right host with the wrong database', () => {
    expect(() =>
      parseBootstrapConfig(
        validEnv({
          DATABASE_URL: `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}/otherdb`,
        }),
      ),
    ).toThrow(/database/);
  });

  it('refuses a missing or unparseable DATABASE_URL', () => {
    expect(() =>
      parseBootstrapConfig(validEnv({ DATABASE_URL: undefined } as NodeJS.ProcessEnv)),
    ).toThrow(/DATABASE_URL/);
    expect(() => parseBootstrapConfig(validEnv({ DATABASE_URL: 'not a url' }))).toThrow(
      /DATABASE_URL/,
    );
  });

  it('enforces the 14-character password minimum (13 refuses, 14 passes)', () => {
    expect(() =>
      parseBootstrapConfig(validEnv({ ADMIN_PASSWORD: 'a'.repeat(13) })),
    ).toThrow(/14/);
    expect(() =>
      parseBootstrapConfig(validEnv({ ADMIN_PASSWORD: 'a'.repeat(14) })),
    ).not.toThrow();
  });

  it.each(['', 'not-an-email', 'missing-at.example.com', 'a@b'])(
    'refuses invalid ADMIN_EMAIL %p',
    (email) => {
      expect(() => parseBootstrapConfig(validEnv({ ADMIN_EMAIL: email }))).toThrow(/ADMIN_EMAIL/);
    },
  );

  it('refuses a blank ADMIN_DISPLAY_NAME', () => {
    expect(() => parseBootstrapConfig(validEnv({ ADMIN_DISPLAY_NAME: '   ' }))).toThrow(
      /ADMIN_DISPLAY_NAME/,
    );
  });

  it('refuses non-PostgreSQL schemes', () => {
    expect(() =>
      parseBootstrapConfig(
        validEnv({
          DATABASE_URL: `mysql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}/neondb`,
        }),
      ),
    ).toThrow(/scheme/);
  });

  it('refuses ports other than empty/5432 and accepts explicit 5432', () => {
    expect(() =>
      parseBootstrapConfig(
        validEnv({
          DATABASE_URL: `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}:6543/neondb`,
        }),
      ),
    ).toThrow(/port/);
    expect(() =>
      parseBootstrapConfig(
        validEnv({
          DATABASE_URL: `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}:5432/neondb`,
        }),
      ),
    ).not.toThrow();
  });

  it.each(['host', 'hostaddr', 'port', 'user', 'password', 'dbname'])(
    'refuses destination/credential override parameter %s',
    (key) => {
      expect(() =>
        parseBootstrapConfig(
          validEnv({
            DATABASE_URL: `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}/neondb?${key}=evil`,
          }),
        ),
      ).toThrow(new RegExp(`parameter '${key}'`));
    },
  );

  it('refuses unknown query parameters', () => {
    expect(() =>
      parseBootstrapConfig(
        validEnv({
          DATABASE_URL: `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}/neondb?unknown_thing=1`,
        }),
      ),
    ).toThrow(/non-allowed parameter 'unknown_thing'/);
  });

  it('accepts the legitimate Neon/Prisma parameter set', () => {
    expect(() =>
      parseBootstrapConfig(
        validEnv({
          DATABASE_URL:
            `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}/neondb` +
            '?sslmode=require&channel_binding=require&connection_limit=5&pool_timeout=20&connect_timeout=10&pgbouncer=false',
        }),
      ),
    ).not.toThrow();
  });

  it('refuses fragments and credential-less URLs', () => {
    expect(() =>
      parseBootstrapConfig(
        validEnv({
          DATABASE_URL: `postgresql://svc:s3cret-value@${BOOTSTRAP_PRODUCTION_HOST}/neondb#frag`,
        }),
      ),
    ).toThrow(/fragment/);
    expect(() =>
      parseBootstrapConfig(
        validEnv({
          DATABASE_URL: `postgresql://svc@${BOOTSTRAP_PRODUCTION_HOST}/neondb`,
        }),
      ),
    ).toThrow(/credentials/);
  });

  it('never embeds secrets in refusal messages', () => {
    const attempts: Array<() => void> = [
      () => parseBootstrapConfig(validEnv({ CONFIRM_BOOTSTRAP_ADMIN: 'nope' })),
      () => parseBootstrapConfig(validEnv({ ADMIN_PASSWORD: 'short' })),
      () =>
        parseBootstrapConfig(
          validEnv({ DATABASE_URL: 'postgresql://svc:s3cret-value@localhost:5432/neondb' }),
        ),
    ];
    for (const attempt of attempts) {
      try {
        attempt();
        throw new Error('expected refusal');
      } catch (err) {
        const message = err instanceof Error ? err.message : '';
        expect(message).not.toContain(VALID_PASSWORD);
        expect(message).not.toContain('s3cret-value');
        expect(message).not.toContain('postgresql://');
      }
    }
  });
});

interface FakeClientOptions {
  admins: number;
  totalUsers: number;
  failCredential?: boolean;
  failAudit?: boolean;
}

function fakeClient({ admins, totalUsers, failCredential, failAudit }: FakeClientOptions) {
  const calls: Array<{ op: string; data?: unknown }> = [];
  const tx: BootstrapClient = {
    user: {
      count: async (args) => {
        calls.push({ op: args?.where?.role === 'admin' ? 'user.count:admins' : 'user.count:total' });
        return args?.where?.role === 'admin' ? admins : totalUsers;
      },
      create: async (args) => {
        calls.push({ op: 'user.create', data: args.data });
        return { id: 'created-admin-id' };
      },
    },
    userCredential: {
      create: async (args) => {
        calls.push({ op: 'userCredential.create', data: args.data });
        if (failCredential) throw new Error('credential insert failed (mock)');
        return {};
      },
    },
    auditEvent: {
      create: async (args) => {
        calls.push({ op: 'auditEvent.create', data: args.data });
        if (failAudit) throw new Error('audit insert failed (mock)');
        return {};
      },
    },
    $executeRawUnsafe: async (sql: string) => {
      calls.push({ op: 'lock', data: sql });
      return 0;
    },
    $transaction: async (fn) => fn(tx),
  };
  const client: BootstrapClient = {
    user: tx.user,
    userCredential: tx.userCredential,
    auditEvent: tx.auditEvent,
    $executeRawUnsafe: tx.$executeRawUnsafe,
    $transaction: tx.$transaction,
  };
  const writeOps = () => calls.filter((c) => c.op.endsWith('.create'));
  return { client, calls, writeOps };
}

describe('runBootstrap: inert unless the database is empty', () => {
  const config = () => parseBootstrapConfig(validEnv());

  it('refuses when an administrator already exists and writes nothing', async () => {
    const { client, calls, writeOps } = fakeClient({ admins: 1, totalUsers: 1 });
    await expect(runBootstrap(client, config())).rejects.toThrow(/already exist/);
    expect(writeOps()).toHaveLength(0);
    expect(calls.map((c) => c.op)).toEqual(['lock', 'user.count:admins']);
  });

  it('refuses when any user exists (even without an admin) and writes nothing', async () => {
    const { client, calls, writeOps } = fakeClient({ admins: 0, totalUsers: 2 });
    await expect(runBootstrap(client, config())).rejects.toThrow(/already exist/);
    expect(writeOps()).toHaveLength(0);
    expect(calls.map((c) => c.op)).toEqual(['lock', 'user.count:admins', 'user.count:total']);
  });

  it('acquires the advisory lock before counting (race guard ordering)', async () => {
    const { client, calls } = fakeClient({ admins: 0, totalUsers: 0 });
    await runBootstrap(client, config(), async () => 'hash');
    expect(calls[0].op).toBe('lock');
    expect(String(calls[0].data)).toContain('pg_advisory_xact_lock');
  });

  it('propagates credential failure and never reaches the audit insert', async () => {
    const { client, calls } = fakeClient({ admins: 0, totalUsers: 0, failCredential: true });
    await expect(runBootstrap(client, config())).rejects.toThrow(/credential insert failed/);
    expect(calls.map((c) => c.op)).toEqual([
      'lock',
      'user.count:admins',
      'user.count:total',
      'user.create',
      'userCredential.create',
    ]);
  });

  it('propagates audit failure after user and credential creation attempts', async () => {
    const { client, calls } = fakeClient({ admins: 0, totalUsers: 0, failAudit: true });
    await expect(runBootstrap(client, config())).rejects.toThrow(/audit insert failed/);
    expect(calls.map((c) => c.op)).toEqual([
      'lock',
      'user.count:admins',
      'user.count:total',
      'user.create',
      'userCredential.create',
      'auditEvent.create',
    ]);
  });

  it('creates exactly one admin with a verifiable Argon2id hash, in order', async () => {
    const { client, calls } = fakeClient({ admins: 0, totalUsers: 0 });
    const created = await runBootstrap(client, config());
    expect(created).toEqual({
      id: 'created-admin-id',
      email: 'operator@example.com',
      role: 'admin',
    });
    expect(calls.map((c) => c.op)).toEqual([
      'lock',
      'user.count:admins',
      'user.count:total',
      'user.create',
      'userCredential.create',
      'auditEvent.create',
    ]);
    const userData = calls[3].data as { email: string; displayName: string; role: string };
    expect(userData).toEqual({
      email: 'operator@example.com',
      displayName: 'Site Operator',
      role: 'admin',
    });
    const credData = calls[4].data as { userId: string; passwordHash: string };
    expect(credData.userId).toBe('created-admin-id');
    expect(credData.passwordHash).not.toContain(VALID_PASSWORD);
    await expect(verifyPassword(credData.passwordHash, VALID_PASSWORD)).resolves.toBe(true);
    await expect(verifyPassword(credData.passwordHash, 'wrong-password-value')).resolves.toBe(false);
    const auditData = calls[5].data as {
      actorId: string;
      action: string;
      entityType: string;
      entityId: string;
      metadata: Record<string, unknown>;
    };
    expect(auditData).toEqual({
      actorId: 'created-admin-id',
      action: 'admin.bootstrap',
      entityType: 'user',
      entityId: 'created-admin-id',
      metadata: { role: 'admin', source: 'bootstrap-admin-cli' },
    });
    expect(JSON.stringify(auditData)).not.toContain(VALID_PASSWORD);
    expect(JSON.stringify(auditData)).not.toContain(credData.passwordHash);
  });
});

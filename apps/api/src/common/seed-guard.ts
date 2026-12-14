/**
 * M9 seed guard: the Prisma seed TRUNCATEs every editorial table, so it
 * must never run against production by accident. Pure function (unit
 * tested); the seed script calls it before any database operation.
 *
 * Hardening (first-admin audit): the NODE_ENV check alone is bypassable by
 * running the seed with NODE_ENV unset/development while DATABASE_URL
 * points at Neon production. The seed is therefore local-only: any
 * DATABASE_URL whose host is not a known local host is refused regardless
 * of NODE_ENV or ALLOW_DESTRUCTIVE_SEED.
 */
const LOCAL_SEED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  'postgres',
  'host.docker.internal',
]);

export function assertSeedTargetIsLocal(databaseUrl: string | undefined): void {
  if (!databaseUrl?.trim()) return;
  let host: string;
  try {
    host = new URL(databaseUrl.trim()).hostname.toLowerCase();
  } catch {
    throw new Error(
      'Refusing to run the destructive seed: DATABASE_URL is not a valid URL.',
    );
  }
  if (!LOCAL_SEED_HOSTS.has(host)) {
    throw new Error(
      `Refusing to run the destructive seed against non-local database host '${host}'. ` +
        'The seed is local-only; use scripts/bootstrap-admin.ts for production provisioning.',
    );
  }
}

export function assertSeedAllowed(env: NodeJS.ProcessEnv = process.env): void {
  assertSeedTargetIsLocal(env.DATABASE_URL);
  if (env.NODE_ENV === 'production' && env.ALLOW_DESTRUCTIVE_SEED !== 'true') {
    throw new Error(
      'Refusing to run the destructive seed with NODE_ENV=production. ' +
        'Set ALLOW_DESTRUCTIVE_SEED=true explicitly to proceed.',
    );
  }
}

/** Redacted `protocol//host:port/db` summary for logs (never credentials). */
export function describeSeedTarget(databaseUrl: string | undefined): string {
  if (!databaseUrl) return '(DATABASE_URL unset)';
  try {
    const u = new URL(databaseUrl);
    return `${u.protocol}//${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return '(unparseable DATABASE_URL)';
  }
}

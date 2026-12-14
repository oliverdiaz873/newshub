/**
 * First-admin bootstrap gates (pure functions, unit tested).
 *
 * The bootstrap script (scripts/bootstrap-admin.ts) is an operator-run,
 * one-shot provisioning tool — there is intentionally NO HTTP endpoint for
 * creating the first administrator. These gates run before any database
 * connection is opened and never interpolate secret values (URLs,
 * passwords) into error messages.
 */

export const BOOTSTRAP_CONFIRM_VALUE = 'CREATE_FIRST_ADMIN';
export const BOOTSTRAP_MIN_PASSWORD_LENGTH = 14;
export const BOOTSTRAP_PRODUCTION_HOST =
  'ep-dawn-sunset-aqvyjlzr.c-8.us-east-1.aws.neon.tech';
export const BOOTSTRAP_PRODUCTION_DATABASE = 'neondb';

export class BootstrapRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BootstrapRefusedError';
  }
}

export interface BootstrapConfig {
  databaseUrl: string;
  host: string;
  databaseName: string;
  email: string;
  displayName: string;
  password: string;
}

export interface DatabaseTarget {
  host: string;
  databaseName: string;
  isPooled: boolean;
}

/**
 * Query parameters a legitimate Neon/Prisma connection string may carry.
 * Anything else — in particular destination/credential overrides such as
 * `host`, `hostaddr`, `port`, `user`, `password` or `dbname` — is refused,
 * so the validated host/database can never diverge from the connected one.
 */
const ALLOWED_QUERY_PARAMS = new Set([
  'sslmode',
  'channel_binding',
  'connection_limit',
  'pool_timeout',
  'connect_timeout',
  'pgbouncer',
]);
const ALLOWED_PROTOCOLS = new Set(['postgresql:', 'postgres:']);

export function parseDatabaseTarget(rawUrl: string | undefined): DatabaseTarget {
  if (!rawUrl?.trim()) {
    throw new BootstrapRefusedError('DATABASE_URL is not set.');
  }
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new BootstrapRefusedError('DATABASE_URL is not a valid URL.');
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new BootstrapRefusedError(
      'DATABASE_URL scheme must be postgresql: or postgres:.',
    );
  }
  if (url.hash) {
    throw new BootstrapRefusedError('DATABASE_URL must not contain a fragment.');
  }
  if (url.port !== '' && url.port !== '5432') {
    throw new BootstrapRefusedError(
      'DATABASE_URL port must be empty or 5432.',
    );
  }
  if (!url.username || !url.password) {
    throw new BootstrapRefusedError('DATABASE_URL must include credentials.');
  }
  for (const key of url.searchParams.keys()) {
    if (!ALLOWED_QUERY_PARAMS.has(key.toLowerCase())) {
      throw new BootstrapRefusedError(
        `DATABASE_URL contains a non-allowed parameter '${key}'.`,
      );
    }
  }
  const host = url.hostname.toLowerCase();
  return {
    host,
    databaseName: url.pathname.replace(/^\//, ''),
    isPooled: host.includes('-pooler.'),
  };
}

/**
 * The bootstrap only ever targets the explicit Neon production DIRECT
 * endpoint. Pooled hosts (transaction-mode pooler), the validation branch,
 * localhost and any other host/database combination are refused.
 */
export function assertProductionDirectTarget(target: DatabaseTarget): void {
  if (target.isPooled) {
    throw new BootstrapRefusedError(
      'Refusing pooled database endpoint for bootstrap; use the direct production connection.',
    );
  }
  if (target.host !== BOOTSTRAP_PRODUCTION_HOST) {
    throw new BootstrapRefusedError(
      `Refusing non-production database host '${target.host}' for bootstrap.`,
    );
  }
  if (target.databaseName !== BOOTSTRAP_PRODUCTION_DATABASE) {
    throw new BootstrapRefusedError(
      `Refusing bootstrap against database '${target.databaseName}'; expected '${BOOTSTRAP_PRODUCTION_DATABASE}'.`,
    );
  }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseBootstrapConfig(
  env: NodeJS.ProcessEnv = process.env,
): BootstrapConfig {
  if (env.CONFIRM_BOOTSTRAP_ADMIN !== BOOTSTRAP_CONFIRM_VALUE) {
    throw new BootstrapRefusedError(
      `CONFIRM_BOOTSTRAP_ADMIN must be exactly '${BOOTSTRAP_CONFIRM_VALUE}'.`,
    );
  }
  const target = parseDatabaseTarget(env.DATABASE_URL);
  assertProductionDirectTarget(target);

  const email = env.ADMIN_EMAIL?.trim().toLowerCase() ?? '';
  if (!email || email.length > 255 || !EMAIL_PATTERN.test(email)) {
    throw new BootstrapRefusedError('ADMIN_EMAIL is missing or is not a valid email address.');
  }
  const displayName = env.ADMIN_DISPLAY_NAME?.trim() ?? '';
  if (!displayName || displayName.length > 100) {
    throw new BootstrapRefusedError('ADMIN_DISPLAY_NAME is missing or too long.');
  }
  const password = env.ADMIN_PASSWORD ?? '';
  if (password.length < BOOTSTRAP_MIN_PASSWORD_LENGTH) {
    throw new BootstrapRefusedError(
      `ADMIN_PASSWORD must be at least ${BOOTSTRAP_MIN_PASSWORD_LENGTH} characters.`,
    );
  }
  return {
    databaseUrl: (env.DATABASE_URL as string).trim(),
    host: target.host,
    databaseName: target.databaseName,
    email,
    displayName,
    password,
  };
}

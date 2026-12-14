/**
 * First-administrator bootstrap (operator-run, one-shot).
 *
 * Creates exactly one `admin` user when — and only when — the target
 * production database still has zero users. There is deliberately no HTTP
 * endpoint for this; the script is inert after the first administrator
 * exists. It must never be confused with the destructive dev seed
 * (prisma/seed.ts), which truncates tables and uses known dev credentials.
 *
 * Required environment (values never printed or accepted via CLI args):
 *   DATABASE_URL              direct Neon production connection (unpooled)
 *   CONFIRM_BOOTSTRAP_ADMIN   exactly CREATE_FIRST_ADMIN
 *   ADMIN_EMAIL               administrator email
 *   ADMIN_DISPLAY_NAME        administrator display name
 *   ADMIN_PASSWORD            at least 14 characters
 *
 * Run (future authorized operation only):
 *   npm run admin:bootstrap
 */
import { PrismaClient } from '@prisma/client';
import {
  BootstrapRefusedError,
  parseBootstrapConfig,
  type BootstrapConfig,
} from '../src/common/bootstrap-admin-guard';
import { hashPassword } from '../src/modules/auth/password';

export interface BootstrapClient {
  user: {
    count(args?: { where?: { role?: string } }): Promise<number>;
    create(args: {
      data: { email: string; displayName: string; role: string };
    }): Promise<{ id: string }>;
  };
  userCredential: {
    create(args: {
      data: { userId: string; passwordHash: string };
    }): Promise<unknown>;
  };
  auditEvent: {
    create(args: {
      data: {
        actorId: string;
        action: string;
        entityType: string;
        entityId: string;
        metadata: Record<string, unknown>;
      };
    }): Promise<unknown>;
  };
  $executeRawUnsafe(sql: string, ...params: unknown[]): Promise<number>;
  $transaction<T>(fn: (tx: BootstrapClient) => Promise<T>): Promise<T>;
}

export async function runBootstrap(
  client: BootstrapClient,
  config: BootstrapConfig,
  hash: (password: string) => Promise<string> = hashPassword,
): Promise<{ id: string; email: string; role: string }> {
  // Hashing happens before the transaction so the advisory lock (below) is
  // held only for the short check-and-insert critical section.
  const passwordHash = await hash(config.password);
  return client.$transaction(async (tx) => {
    // Serialize concurrent bootstraps: the transaction-scoped advisory lock
    // is held until commit/rollback, so a second process recounts only
    // after the first one has committed (and then refuses). The counts and
    // inserts must stay inside the transaction for this to be race-free.
    await tx.$executeRawUnsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      'newshub-bootstrap-admin',
    );
    const adminCount = await tx.user.count({ where: { role: 'admin' } });
    if (adminCount > 0) {
      throw new BootstrapRefusedError(
        `Refusing bootstrap: ${adminCount} administrator(s) already exist.`,
      );
    }
    const totalUsers = await tx.user.count();
    if (totalUsers > 0) {
      throw new BootstrapRefusedError(
        `Refusing bootstrap: ${totalUsers} user(s) already exist.`,
      );
    }
    const user = await tx.user.create({
      data: { email: config.email, displayName: config.displayName, role: 'admin' },
    });
    await tx.userCredential.create({
      data: { userId: user.id, passwordHash },
    });
    await tx.auditEvent.create({
      data: {
        actorId: user.id,
        action: 'admin.bootstrap',
        entityType: 'user',
        entityId: user.id,
        metadata: { role: 'admin', source: 'bootstrap-admin-cli' },
      },
    });
    return { id: user.id, email: config.email, role: 'admin' };
  });
}

async function main(): Promise<void> {
  let config: BootstrapConfig | undefined;
  let client: PrismaClient | undefined;
  try {
    config = parseBootstrapConfig(process.env);
    client = new PrismaClient({
      datasources: { db: { url: config.databaseUrl } },
    });
    const created = await runBootstrap(
      client as unknown as BootstrapClient,
      config,
    );
    console.log(
      JSON.stringify({
        status: 'BOOTSTRAP_OK',
        id: created.id,
        email: created.email,
        role: created.role,
      }),
    );
  } catch (err) {
    let message = err instanceof Error ? err.message : String(err);
    if (config) {
      message = message.split(config.databaseUrl).join('<redacted-url>');
      if (config.password) message = message.split(config.password).join('<redacted>');
    }
    if (err instanceof BootstrapRefusedError) {
      console.error(JSON.stringify({ status: 'BOOTSTRAP_REFUSED', reason: message }));
    } else {
      console.error(JSON.stringify({ status: 'BOOTSTRAP_FAILED', error: message.slice(0, 300) }));
    }
    process.exitCode = 1;
  } finally {
    await client?.$disconnect();
  }
}

// Only run when executed directly (`npm run admin:bootstrap`), never on import.
if (require.main === module) {
  void main();
}

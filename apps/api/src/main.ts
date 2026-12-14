import 'reflect-metadata';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { ProblemExceptionFilter } from './common/http/problem.filter';
import { CacheControlInterceptor } from './common/http/cache-control.interceptor';

/**
 * Behind exactly one trusted reverse proxy, Express must trust the
 * first hop or `req.ip` (throttler, auth rate limits) collapses every
 * client onto the proxy's address. Opt-in only: TRUST_PROXY=true.
 * Anything else ("1", "yes", unset) keeps the direct-connection
 * behavior. If the deployment gains more proxy hops (e.g. CDN + LB),
 * raise the hop count consciously — never trust all hops blindly.
 */
export function configureTrustProxy(
  getInstance: () => { set: (key: string, value: unknown) => void },
): boolean {
  if (process.env.TRUST_PROXY !== 'true') return false;
  getInstance().set('trust proxy', 1);
  return true;
}

/**
 * Listen port (Fase 5, Render): READ from `PORT` at runtime — Render assigns
 * it dynamically (default 10000 there) and Docker must not pin a fixed
 * production port. Unset keeps the historical local default (3001, used by
 * native dev and the local Docker Compose topology, which sets PORT itself).
 * A present-but-invalid value fails fast instead of listening somewhere
 * unexpected.
 */
export function resolvePort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PORT?.trim();
  if (!raw) return 3001;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`[config] PORT must be an integer between 1 and 65535 (got "${raw}").`);
  }
  const port = Number(raw);
  if (port < 1 || port > 65535) {
    throw new Error(`[config] PORT must be an integer between 1 and 65535 (got "${raw}").`);
  }
  return port;
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // Graceful shutdown: on SIGTERM/SIGINT (Render deploys/restarts) Nest runs
  // module teardown (e.g. Prisma $disconnect) instead of dying abruptly.
  app.enableShutdownHooks();
  if (configureTrustProxy(() => app.getHttpAdapter().getInstance())) {
    // Startup diagnosis only (no values): confirms the one-hop trust setup.
    console.log('[config] TRUST_PROXY=true: trusting exactly one proxy hop.');
  }
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.use(cookieParser());
  // Storefront and Dashboard are both first-party browser clients of
  // this API (ADR-012). CORS allows exactly these two origins, each
  // falling back to its local dev default when unset. Production must
  // set both explicitly (see .env.example) — no wildcard origins.
  const dashboardOrigin = (process.env.DASHBOARD_URL ?? 'http://localhost:3212').trim();
  const storefrontOrigin = (process.env.STOREFRONT_URL ?? 'http://localhost:3000').trim();
  const allowedOrigins = [dashboardOrigin, storefrontOrigin].filter((o) => o.length > 0);
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
  );
  app.useGlobalFilters(new ProblemExceptionFilter());
  app.useGlobalInterceptors(new CacheControlInterceptor());
  // Bind explicitly on all interfaces: Render forwards traffic to the
  // container on $PORT and requires reachability on 0.0.0.0 (the previous
  // host-less listen relied on Node's unspecified-address default).
  await app.listen(resolvePort(), '0.0.0.0');
}

// Only bootstrap when executed as the entrypoint (`node dist/main.js`),
// never on import (unit tests import configureTrustProxy from here).
if (require.main === module) {
  void bootstrap().catch((err) => console.error(err));
}

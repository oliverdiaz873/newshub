import { defineConfig } from '@playwright/test';
import path from 'node:path';

const API_DIR = path.resolve(__dirname, '../api');
const DASHBOARD_DIR = path.resolve(__dirname, '../dashboard');
const STOREFRONT_DIR = path.resolve(__dirname, '../storefront');
// Overridable for CI (which sets a password); local default uses trust auth.
const E2E_DB =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres@localhost:5433/newshub_e2e';
// Sensitive: must come from the environment (CI job env or local gitignored
// .env.e2e, see .env.example). No fallback value in code.
const E2E_JWT = process.env.E2E_JWT_SECRET;
// Phase 3 Docker mode: services run in compose.e2e.yaml (project
// newshub-e2e) on the same published ports 3210-3212; Playwright only
// drives the browser. Without this flag the native flow below is
// byte-identical to before (dev servers + host migrate/seed).
const DOCKER_MODE = process.env.E2E_DOCKER === '1';
if (!E2E_JWT && !DOCKER_MODE) {
  throw new Error(
    'E2E setup refused: E2E_JWT_SECRET is unset. ' +
      'Set it to the JWT secret the E2E API should boot with ' +
      '(any test-only value; isolated newshub_e2e database).',
  );
}

/**
 * Browser E2E (P0-3): dashboard + storefront + API against an isolated
 * newshub_e2e database. workers:1, retries:2 on CI only. Native mode
 * boots dev servers on the host (PostgreSQL expected locally, see
 * README); E2E_DOCKER=1 instead targets the compose.e2e.yaml stack
 * (scripts/e2e-docker.mjs owns its lifecycle).
 */
export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: 'http://localhost:3212',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Cold boots (empty .next after pretest clean) can take minutes locally.
  // Docker mode: services are already up (compose --wait in the wrapper).
  webServer: DOCKER_MODE ? undefined : [
    {
      command: 'npm run dev',
      cwd: API_DIR,
      url: 'http://localhost:3211/api/v1/health',
      reuseExistingServer: false,
      timeout: 300_000,
      env: {
        DATABASE_URL: E2E_DB,
        DATABASE_URL_UNPOOLED: E2E_DB,
        TEST_DATABASE_URL: E2E_DB,
        // E2E_JWT is guaranteed set by the guard above whenever this
        // native branch runs; the fallback only satisfies the type.
        JWT_SECRET: E2E_JWT ?? '',
        PORT: '3211',
        DASHBOARD_URL: 'http://localhost:3212',
        STOREFRONT_URL: 'http://localhost:3210',
        API_PUBLIC_URL: 'http://localhost:3211',
        // Isolated uploads: never the dev storage/ (see scripts/pretest.cjs).
        MEDIA_DIR: path.resolve(API_DIR, '.tmp', 'e2e-storage'),
        // Fase 8 opt-in: when the launching process sets STORAGE_PROVIDER=s3
        // (plus S3_* vars, credentials only in that process env, never in
        // files), the E2E API boots against the real bucket instead of the
        // local MEDIA_DIR above. Unset => historical local-storage behavior.
        ...(process.env.STORAGE_PROVIDER
          ? {
              STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
              S3_ENDPOINT: process.env.S3_ENDPOINT ?? 'https://t3.storage.dev',
              S3_REGION: process.env.S3_REGION ?? 'auto',
              S3_BUCKET: process.env.S3_BUCKET ?? '',
              S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID ?? '',
              S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY ?? '',
              S3_DELIVERY: process.env.S3_DELIVERY ?? 'proxy',
            }
          : {}),
      },
    },
    {
      command: 'npm run dev -- --port 3212',
      cwd: DASHBOARD_DIR,
      url: 'http://localhost:3212/login',
      reuseExistingServer: false,
      timeout: 300_000,
      env: { NEXT_PUBLIC_API_URL: 'http://localhost:3211/api/v1' },
    },
    {
      command: 'npm run dev -- --port 3210',
      cwd: STOREFRONT_DIR,
      url: 'http://localhost:3210/es',
      reuseExistingServer: false,
      timeout: 300_000,
      env: { NEXT_PUBLIC_API_URL: 'http://localhost:3211/api/v1' },
    },
  ],
});

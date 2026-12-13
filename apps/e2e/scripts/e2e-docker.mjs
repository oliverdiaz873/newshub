#!/usr/bin/env node
/**
 * Phase 3 E2E-Docker runner: Playwright on the HOST against the
 * compose.e2e.yaml stack (project `newshub-e2e`).
 *
 *   node scripts/e2e-docker.mjs [playwright args...]
 *   npm run test:docker -- tests/auth.spec.ts
 *
 * Safety contract (do not weaken):
 * - Always `-p newshub-e2e` + the explicit compose.e2e.yaml file.
 * - Ports 3210-3213 are probed first; if occupied the run aborts.
 *   This script NEVER kills processes to free ports. The probe is a
 *   best-effort diagnostic only (TOCTOU): the authoritative check is
 *   the bind performed by `docker compose up` itself.
 * - `down -v` runs only after verifyCleanupScope() proves every volume
 *   declared by the E2E compose file is named `newshub_e2e_*`. It can
 *   therefore never delete the development volumes
 *   (newshub_pgdata / newshub_media). If the scope cannot be proven,
 *   cleanup falls back to a plain `down` (containers removed, volumes
 *   kept) and reports failure.
 * - Errors are thrown, never `process.exit()` inside the try block, so
 *   the `finally` cleanup runs on EVERY failure path (partial `up`
 *   included). The process exit code is decided once, at top level:
 *   Playwright's own code wins; a cleanup failure turns a green run
 *   into exit 1 without masking the original error.
 * - SIGINT/SIGTERM: the current child (compose up / Playwright) is
 *   asked to stop, cleanup runs once, and the wrapper exits 130/143.
 *   A second signal during termination or cleanup is logged and
 *   ignored so cleanup always completes. (Children are spawned
 *   asynchronously precisely so signal handlers can run while they
 *   execute; spawnSync would block the event loop.) Platform note:
 *   signal *delivery* semantics are OS-owned — on Windows the handler
 *   runs for interactive Ctrl+C in an attached console (and SIGTERM
 *   works normally on Linux/CI), but a programmatic kill from another
 *   process in a console-less Windows session may terminate the
 *   wrapper without its handler running; no in-process code can
 *   intercept TerminateProcess. The next run's port preflight detects
 *   any residue and refuses to proceed until it is removed manually.
 * - Environment precedence: values in .env.e2e.docker override the
 *   process environment for the Playwright child. Keys present in both
 *   with different values are warned about (names only, never values).
 * - E2E_DOCKER_KEEP_STACK=1 skips cleanup for debugging (stack stays up).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT = 'newshub-e2e';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const E2E_DIR = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(E2E_DIR, '..', '..');
const COMPOSE_FILE = path.join(REPO_ROOT, 'compose.e2e.yaml');
const ENV_FILE = path.join(REPO_ROOT, '.env.e2e.docker');
const PORTS = [3210, 3211, 3212, 3213];
const REQUIRED_VARS = [
  'E2E_POSTGRES_PASSWORD',
  'E2E_JWT_SECRET',
  'E2E_EDITOR_PASSWORD',
  'E2E_REVIEWER_PASSWORD',
  'E2E_ADMIN_PASSWORD',
];

class WrapperError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WrapperError';
  }
}

let currentChild = null;
let terminatingSignal = null;
let cleaning = false;
let cleaned = false;

function onSignal(signal) {
  if (cleaning) {
    console.error(`e2e-docker: received ${signal} during cleanup — ignoring; cleanup will complete.`);
    return;
  }
  if (terminatingSignal) {
    console.error(`e2e-docker: second signal ${signal} ignored (first: ${terminatingSignal}); cleanup will still run.`);
    return;
  }
  terminatingSignal = signal;
  console.error(`e2e-docker: received ${signal} — stopping current step; cleanup will run.`);
  if (currentChild) {
    try {
      currentChild.kill(signal);
    } catch {
      // Child already gone; the close handler resolves the step.
    }
  }
}
process.on('SIGINT', () => onSignal('SIGINT'));
process.on('SIGTERM', () => onSignal('SIGTERM'));

function signalExitCode(signal) {
  return signal === 'SIGINT' ? 130 : 143;
}

function parseEnvFile(file) {
  const env = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

function probePort(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function assertPortsFree() {
  const busy = [];
  for (const port of PORTS) {
    if (!(await probePort(port))) busy.push(port);
  }
  if (busy.length > 0) {
    throw new WrapperError(
      `port(s) ${busy.join(', ')} already in use. Stop the native E2E/dev ` +
        `stack first — this wrapper never kills processes.`,
    );
  }
}

function composeArgs(...extra) {
  return ['compose', '-p', PROJECT, '-f', COMPOSE_FILE, '--env-file', ENV_FILE, ...extra];
}

/** Async spawn (event loop stays free for signal handling). Never throws. */
function spawnAsync(command, args, options = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: 'inherit', ...options });
    } catch (err) {
      resolve({ status: 1, signal: null, error: err });
      return;
    }
    currentChild = child;
    child.once('error', (error) => {
      if (currentChild === child) currentChild = null;
      resolve({ status: 1, signal: null, error });
    });
    child.once('close', (status, signal) => {
      if (currentChild === child) currentChild = null;
      resolve({ status, signal, error: null });
    });
  });
}

/** Synchronous compose run for short cleanup/config steps. Logs spawn errors. */
function runComposeSync(args) {
  const res = spawnSync('docker', composeArgs(...args), { stdio: 'inherit', cwd: REPO_ROOT });
  if (res.error) {
    console.error(`e2e-docker: failed to spawn docker ${args.join(' ')}: ${res.error.message}`);
    return 1;
  }
  return res.status ?? 1;
}

/**
 * The ONLY gate allowed to approve `down -v`: the project name is the
 * fixed E2E constant, the compose file is the explicit E2E one, and
 * every volume it declares carries the `newshub_e2e_` prefix.
 */
function verifyCleanupScope() {
  if (PROJECT !== 'newshub-e2e') return false;
  if (path.basename(COMPOSE_FILE) !== 'compose.e2e.yaml') return false;
  const res = spawnSync('docker', composeArgs('config', '--volumes'), {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  if (res.error || res.status !== 0) return false;
  const volumes = (res.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return volumes.length > 0 && volumes.every((v) => v.startsWith('newshub_e2e_'));
}

/** Runs at most once. Returns true only if cleanup fully succeeded. */
function cleanupOnce() {
  if (cleaned) return true;
  cleaned = true;
  cleaning = true;
  try {
    if (process.env.E2E_DOCKER_KEEP_STACK === '1') {
      console.log('e2e-docker: E2E_DOCKER_KEEP_STACK=1 — stack left running (no cleanup).');
      return true;
    }
    if (!verifyCleanupScope()) {
      console.error(
        'e2e-docker: cleanup scope NOT proven E2E-only — refusing `down -v`; ' +
          'running plain `down` and leaving volumes in place (treated as cleanup failure).',
      );
      runComposeSync(['down', '--remove-orphans']);
      return false; // volumes intentionally kept => cleanup incomplete
    }
    const status = runComposeSync(['down', '-v', '--remove-orphans']);
    if (status !== 0) {
      console.error(`e2e-docker: cleanup compose down -v failed (exit ${status}).`);
      return false;
    }
    return true;
  } finally {
    cleaning = false;
  }
}

async function main() {
  let exitCode = 1;
  let stackStarted = false;
  try {
    const userArgs = process.argv.slice(2);
    if (userArgs[0] === '--') userArgs.shift();
    if (!existsSync(ENV_FILE)) {
      throw new WrapperError(`missing ${ENV_FILE} — copy .env.e2e.docker.example to .env.e2e.docker first.`);
    }
    if (!existsSync(COMPOSE_FILE)) throw new WrapperError(`missing ${COMPOSE_FILE}.`);
    const fileEnv = parseEnvFile(ENV_FILE);
    const missing = REQUIRED_VARS.filter((k) => !fileEnv[k]?.trim());
    if (missing.length > 0) {
      throw new WrapperError(`missing required variable(s) in .env.e2e.docker: ${missing.join(', ')}`);
    }
    if (fileEnv.NEXT_DOCKER_LOCAL_IMAGE_MODE !== 'true') {
      throw new WrapperError('NEXT_DOCKER_LOCAL_IMAGE_MODE must be "true" in .env.e2e.docker for the local E2E stack (see example).');
    }
    if (!/^[A-Za-z0-9._~-]+$/.test(fileEnv.E2E_POSTGRES_PASSWORD)) {
      throw new WrapperError('E2E_POSTGRES_PASSWORD must be URL-safe (a-z A-Z 0-9 - _ . ~): it is interpolated into DATABASE_URL.');
    }
    const overridden = REQUIRED_VARS.filter(
      (k) => process.env[k] && fileEnv[k] && process.env[k] !== fileEnv[k],
    );
    if (overridden.length > 0) {
      console.error(
        `e2e-docker: warning — .env.e2e.docker overrides process env for: ${overridden.join(', ')} (values not shown).`,
      );
    }
    await assertPortsFree();

    const cli = path.join(E2E_DIR, 'node_modules', '@playwright', 'test', 'cli.js');
    if (!existsSync(cli)) {
      throw new WrapperError('Playwright is not installed in apps/e2e (node_modules/@playwright/test/cli.js missing) — run `npm ci` in apps/e2e first.');
    }

    const pgUser = fileEnv.E2E_POSTGRES_USER?.trim() || 'newshub';
    const childEnv = {
      ...process.env,
      ...fileEnv,
      E2E_DOCKER: '1',
      E2E_DATABASE_URL: `postgresql://${pgUser}:${fileEnv.E2E_POSTGRES_PASSWORD}@127.0.0.1:3213/newshub_e2e`,
    };

    stackStarted = true; // from here on, finally-cleanup is armed
    const buildArgs = process.env.E2E_DOCKER_NO_BUILD === '1' ? [] : ['--build'];
    const up = await spawnAsync('docker', composeArgs('up', '-d', ...buildArgs, '--wait'), { cwd: REPO_ROOT });
    if (up.error) throw new WrapperError(`failed to spawn docker compose up: ${up.error.message}`);
    if (terminatingSignal) throw new WrapperError(`interrupted by ${terminatingSignal} during compose up`);
    if (up.status !== 0) throw new WrapperError(`docker compose up failed (exit ${up.status}).`);

    const pw = await spawnAsync(process.execPath, [cli, 'test', ...userArgs], { cwd: E2E_DIR, env: childEnv });
    if (pw.error) throw new WrapperError(`failed to launch Playwright: ${pw.error.message}`);
    if (pw.signal) {
      exitCode = pw.signal === 'SIGINT' || pw.signal === 'SIGTERM' ? signalExitCode(pw.signal) : 1;
      console.error(`e2e-docker: Playwright terminated by signal ${pw.signal}.`);
    } else {
      exitCode = pw.status ?? 1;
    }
  } catch (err) {
    console.error(`e2e-docker: ${err instanceof Error ? err.message : String(err)}`);
    exitCode = terminatingSignal ? signalExitCode(terminatingSignal) : 1;
  } finally {
    if (stackStarted) {
      const cleanupOk = cleanupOnce();
      if (!cleanupOk) {
        console.error(
          'e2e-docker: cleanup FAILED (see above) — E2E resources may remain; ' +
            'inspect with `docker ps -a` / `docker volume ls` filtered by newshub-e2e.',
        );
        if (exitCode === 0) exitCode = 1;
      }
    }
  }
  return exitCode;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`e2e-docker: unexpected failure: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });

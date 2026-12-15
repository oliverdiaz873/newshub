# Getting Started

Newshub is a monorepo with four apps that install and run independently.
There is no root `package.json` and no npm workspaces: run every command
from the corresponding `apps/<name>/` directory.

Verified with Node `v24.18.1`, npm `11.16.0`, Prisma `6.19.3`,
Playwright `1.63.0`. During R-2, `type-check` was executed green in all three
JS apps, `prisma validate` passed, and the e2e `pretest.cjs` cleanup ran clean;
long-running `dev` servers were verified by flags/ports in configs instead of
being launched. `migrate deploy` and the unit suite (90/90) were last executed
green during the PR #39 series on this same machine; per-app `npm install`
follows each committed `package-lock.json` and was not re-run here because
all four `node_modules/` trees already exist.

## Prerequisites

- Node.js 22+ and npm (uses each app's committed `package-lock.json`).
- PostgreSQL 17+ with three databases: `newshub_dev`, `newshub_test`,
  `newshub_e2e` (see Database). The local setup uses a user-space instance
  on the non-default port `5433` (see `apps/api/.env.example`).
- No global tools required; Playwright browsers install via `npx`.

## Installation

From each app directory:

```bash
cd apps/api && npm install
cd ../storefront && npm install
cd ../dashboard && npm install
cd ../e2e && npm install
```

## Environment Variables

Copy each `.env.example` to its local file and adjust hosts/ports:

| App | File | Key variables |
|---|---|---|
| api | `apps/api/.env` | `DATABASE_URL` (dev DB), `TEST_DATABASE_URL` (jest e2e), `PORT=3001`, `JWT_SECRET`, `DASHBOARD_URL`, `STOREFRONT_URL`, `API_PUBLIC_URL` |
| storefront | `apps/storefront/.env.local` | `NEXT_PUBLIC_API_URL=http://localhost:3001/api/v1` |
| dashboard | `apps/dashboard/.env.local` | `NEXT_PUBLIC_API_URL=http://localhost:3001/api/v1`, `NEXT_PUBLIC_STOREFRONT_URL=http://localhost:3000` |
| e2e | `apps/e2e/.env.e2e` (gitignored, exported) | `E2E_DATABASE_URL`, `E2E_*_EMAIL`/`E2E_*_PASSWORD`, `E2E_JWT_SECRET` (required, no fallback), optional `E2E_API_URL` |

`DASHBOARD_URL` is the CORS origin the API allows for cookie-based
refresh (`apps/api/src/main.ts`). Its default is
`http://localhost:3212` (the E2E dashboard), so local dashboard
development on `:3002` must override it to `http://localhost:3002`.

Media storage locally uses the filesystem provider (`MEDIA_DIR`,
default `./storage`) — no S3 variables needed. Production uses
`STORAGE_PROVIDER=s3` with the `S3_*` variables documented in
`apps/api/.env.example` and `docs/deployment.md`; never copy
production credentials into a local `.env` committed anywhere.

## Development

Run each app in its own terminal:

```bash
cd apps/api && npm run dev          # API on :3001 (tsx watch)
cd apps/storefront && npm run dev   # site on :3000 (runs build:locales first)
cd apps/dashboard && npm run dev    # back-office on :3002
```

Port map (dev vs E2E are intentionally different):

| Service | Development | E2E harness |
|---|---|---|
| API | `:3001` | `:3211` |
| Dashboard | `:3002` | `:3212` |
| Storefront | `:3000` | `:3210` |

## Docker (full stack, optional)

The native flow above stays the primary development mode. Docker runs
the same stack in containers (PostgreSQL 17 + API + Storefront +
Dashboard) for reproducibility and deployment parity; it never touches
the native PostgreSQL or `apps/api/storage` on the host.

```bash
cp .env.docker.example .env.docker   # local placeholders only, gitignored
docker compose --env-file .env.docker up -d --build
docker compose --env-file .env.docker ps   # all services healthy
```

- Ports publish on loopback only and are parameterized in
  `.env.docker` (`POSTGRES_HOST_PORT=55433`, `API_HOST_PORT`,
  `STOREFRONT_HOST_PORT`, `DASHBOARD_HOST_PORT`). If the native stack
  owns 3000–3002, pick free alternatives there — origins and public
  URLs derive from them in `compose.yaml`.
- Every `up` re-runs the one-shot `migrate` service (`prisma migrate
  deploy` against the Docker database only; idempotent). The API waits
  for it to succeed. Seeds never run automatically.
- Data lives in the named volumes `newshub_pgdata` and `newshub_media`.
  **Never run `docker compose down -v` on this project** — it destroys
  them. Plain `down` (or `stop`) keeps the data.
- `NEXT_DOCKER_LOCAL_IMAGE_MODE=true` in `.env.docker` enables the
  storefront's local same-origin API/media routing at image build time.
  It is a local-development-only setting; production builds must not
  set it (see `docs/docker/phase-2-plan.md` §14 and ADR-018).
- The E2E harness still runs on the host against native dev servers
  (ports 3210–3212) and is unaffected by the Docker stack.

### E2E against Docker (Phase 3)

Playwright can run against the containerized stack instead of booting
dev servers. The E2E compose project (`newshub-e2e`) is fully isolated
from the development stack (own PostgreSQL volume, media volume,
networks and image tags) and publishes the same harness ports:

```powershell
cp .env.e2e.docker.example .env.e2e.docker   # test credentials, gitignored
cd apps/e2e && npm ci
npm run test:docker            # wrapper: preflight → compose up --wait → test → cleanup
npm run test:docker -- tests/auth.spec.ts   # single spec
```

The wrapper (`scripts/e2e-docker.mjs`) refuses to start if ports
3210–3213 are busy (it never kills processes; the probe is a
best-effort diagnostic — Compose's own bind is authoritative), always
targets project `newshub-e2e` with `compose.e2e.yaml`, and removes
**only** that project's volumes in its cleanup after verifying every
volume is named `newshub_e2e_*` — the development volumes
(`newshub_pgdata`, `newshub_media`) cannot be affected. Cleanup runs
on every exit path, including a partially-failed `compose up`;
interactive `SIGINT`/`SIGTERM` stop the current step, run the same
cleanup once, and exit 130/143 (a second signal during cleanup is
logged and ignored; programmatic kills in console-less Windows
sessions may bypass handlers — the next run's port preflight detects
any residue). A cleanup failure is reported separately and turns the run
non-zero without masking the original Playwright result. Values in
`.env.e2e.docker` take precedence over the process environment for
the test process (conflicts are warned about by name only). Set
`E2E_DOCKER_KEEP_STACK=1` to keep the stack up for debugging. The
native `npm test` flow is unchanged.

Stop everything (data volumes are kept):

```bash
docker compose --env-file .env.docker down
```

For a production-shaped deployment on a single Docker host, see
`compose.prod.yaml` + `.env.production.example` and the
"Production (Docker, single host)" section of
`docs/deployment.md` (external reverse proxy/TLS by design; backup
procedure in `docs/runbooks/backup-restore.md`).

## Database

```bash
cd apps/api
npx prisma migrate deploy   # apply migrations (15 up to date)
npx prisma generate         # regenerate Prisma Client
npm run prisma:seed         # seed dev data (tsx prisma/seed.ts)
```

PostgreSQL is the persistence source of truth; Prisma mirrors the physical
model. Business rules live in `apps/api/docs/business-rules.md` (BR-001…BR-023).

## Testing

```bash
cd apps/api
npm test                    # unit (jest-unit): 90/90 green
npm run test:e2e            # API e2e (jest-e2e, uses TEST_DATABASE_URL)
npm run type-check          # tsc --noEmit (also available in storefront/dashboard)

cd ../e2e
npm test                    # Playwright: pretest cleanup + full suite
                            # (spins API :3211 + dashboard :3212 + storefront :3210
                            # against an isolated newshub_e2e database)
npm run type-check
npm run lint
```

E2E details (harness, coverage matrix): `apps/e2e/docs/coverage.md`.

## Playwright MCP (exploration only)

`apps/e2e` also ships a minimal Playwright MCP setup
(`mcp.config.json` + prompts) for AI-assisted exploration, reproduction and
debugging. It is **not** regression: deterministic CI authority stays in
`apps/e2e/tests/`, and MCP never runs in CI. Details:
`apps/e2e/docs/mcp/README.md`.

```bash
cd apps/e2e && npm run mcp:start   # manual exploration sessions only
```

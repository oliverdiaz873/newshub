# ADR-018: Docker topology for Newshub (Phase 1: PostgreSQL + API)

Status: Proposed
Date-Proposed: 2026-12-12
Owner/Deciders: Oliver (architecture approval) + Phase 1 implementation evidence below
Refs: `compose.yaml`, `apps/api/Dockerfile`, `apps/api/.dockerignore`,
`infrastructure/docker/postgres/init/01-databases.sh`, `.env.docker.example`,
`docs/deployment.md`, `docs/getting-started.md`, `docs/security.md`,
`apps/api/src/main.ts`, `apps/api/src/modules/media/storage.service.ts`,
`apps/api/src/modules/media/cover-url.ts`, `apps/storefront/src/lib/api.ts`,
`apps/dashboard/shared/api/config.ts`

> Status note: Phase 1 (PostgreSQL, API image, one-shot migrate) is
> committed. Phase 2 (Storefront + Dashboard standalone images, Compose
> integration, controlled media migration) is implemented on
> `feat/docker-phase-1` and validated locally (see the Phase 2 addendum
> at the end of this ADR); the same-origin media strategy below was
> spike-decided, not assumed. Still **not verified**: the real Vercel
> deployment (no Vercel config exists in-repo; gate pending) and a
> browser-driven UI pass (network paths proven via curl).
> Per `docs/adr/README.md`, only Oliver can move this ADR to `Accepted`.

## Context

Newshub runs today as four independent host processes plus a user-space
PostgreSQL 17.11 on `127.0.0.1:5433` (`C:\Users\dell\pgsql`). There is no
Dockerfile, Compose file or `.dockerignore` anywhere in the repository
(`docs/deployment.md` records "Not containerized in-repo"). The goals are
reproducibility across machines, parity between local and deployment-like
environments, and a safe specialization path for new services — without
disturbing the working native local flow.

Constraints coming from the code (verified, not assumed):

- No root `package.json`, no npm workspaces: each app installs and builds
  from its own lockfile (`docs/getting-started.md`). Images must therefore
  use per-app build contexts.
- The API has native dependencies (`sharp`, `argon2`, Prisma engine) that
  require glibc; Alpine/musl is the wrong default.
- Scheduling is an in-process cron (`@Cron(EVERY_MINUTE)` in
  `apps/api/src/modules/scheduling/scheduling.service.ts`): more than one
  API replica would duplicate publishing and webhook work.
- The API delivers outbound syndication webhooks, so it needs Internet
  egress; a fully `internal` backend network would break delivery.
- Media files live on local disk behind `MEDIA_DIR`
  (`storage.service.ts:16`, default `./storage`), with public URLs built
  from `API_PUBLIC_URL` (`cover-url.ts:3`).

## Decision

### Topology (Phase 1 scope)

| Service | Image | Internal port | Published (host) | Networks |
|---|---|---|---|---|
| `postgres` | `postgres:17.11-bookworm@sha256:665dc7b3…` | 5432 | `127.0.0.1:55433` (dev only) | `backend` |
| `migrate` | `newshub/api:migrate` (Dockerfile target) | — | — | `backend` |
| `api` | `newshub/api:local` (runtime target) | 3001 | `127.0.0.1:${API_HOST_PORT:-3001}` | `edge`, `backend` |
| `storefront` | `newshub/storefront:local` (standalone) | = published port | `127.0.0.1:${STOREFRONT_HOST_PORT:-3000}` | `edge`, `backend` |
| `dashboard` | `newshub/dashboard:local` (standalone) | = published port | `127.0.0.1:${DASHBOARD_HOST_PORT:-3002}` | `edge` only |

- Project name is pinned (`name: newshub`) and volumes use exact
  machine-unique names `newshub_pgdata` / `newshub_media`, so the saved
  state survives worktree changes.
- `backend` is deliberately **not** `internal: true` (webhook egress).
  PostgreSQL publishes nothing there; its only host publication is the
  loopback dev port. Phase 2 frontends publish on `edge` (loopback only);
  the dashboard joins `edge` only, since its server never calls the API.
- The API image is multi-stage from `node:24-bookworm-slim` pinned by
  digest `sha256:115c0283…`: lockfile install (`npm ci`) → in-image
  `prisma generate` → the project's real build (`tsc -p
  tsconfig.build.json`) → production-pruned runtime running
  `node dist/main.js` as the non-root `node` user, with `openssl` +
  `ca-certificates` for the Prisma engine and webhook TLS. `init: true`
  (tini) gives correct PID 1 signal forwarding; the API image itself
  never runs migrations.
- Update policy for pinned digests: tags and digests are bumped together
  after a smoke build; the floating `17`/`24` channels are never used in
  committed files. PostgreSQL stays on the 17 line (parity with the
  local 17.11 instance) until a major-version upgrade is its own change.

### Networks and ports

Host ports are parameters (`POSTGRES_HOST_PORT`, `API_HOST_PORT`) bound
to `127.0.0.1` in Phase 1. Defaults (55433 / 3001) let the Docker stack
coexist with the native PostgreSQL (5433) and, on machines where the
native API is stopped, with the usual API port. Production publication
and any reverse proxy/TLS are explicitly deferred (Phase 2+ decision).

### Volumes and persistence

- `newshub_pgdata:/var/lib/postgresql/data` — the Docker database is
  fully independent of `C:\Users\dell\pgsql`, which is never mounted,
  read for restore, or otherwise touched by this topology.
- `newshub_media:/data/media` with `MEDIA_DIR=/data/media`; the
  directory is pre-created in the image owned by `node:node` so the
  empty named volume inherits writable ownership. No host media files
  are copied in Phase 1 (population from `apps/api/storage` is a later,
  explicitly approved operation).
- First-init script `infrastructure/docker/postgres/init/01-databases.sh`
  creates `newshub_test` and `newshub_e2e` next to `POSTGRES_DB`
  (`newshub_dev`). Per the official entrypoint it runs only on an empty
  volume; it is LF-pinned via `.gitattributes` because Windows checkouts
  would otherwise break the interpreter line.

### Migrations

Migrations run as the one-shot `migrate` service
(`prisma migrate deploy`, the project's real Prisma config, 15
migrations), never from the API entrypoint and never automatically on
host databases. In the Compose flow the API declares
`depends_on: migrate: service_completed_successfully`, so
`docker compose up -d api` cannot boot the API against an unmigrated
database; the service can also be run standalone with
`docker compose run --rm migrate`. Seeds are never executed by Compose.
The destructive-seed guard (`apps/api/src/common/seed-guard.ts`) is
unchanged and still governs any manual seed.

### Environment and secrets

- Compose interpolation always receives an explicit `--env-file
  .env.docker` (gitignored). `.env.docker.example` ships placeholders
  only and is allowlisted in `.gitignore` alongside `.env.example`
  (without the exception, `.env*` would hide it).
- Required values fail fast via `${VAR:?…}` (`POSTGRES_PASSWORD`,
  `JWT_SECRET`). `DATABASE_URL` is constructed by Compose from
  components, so the password must be URL-safe; this is documented in
  the example file. Secrets are never build-args (they would persist in
  image history) and never baked into images.
- Known limitation: the app reads secrets from environment variables
  only (no `*_FILE` support), so Compose `secrets:` provide no benefit
  without an entrypoint shim; that decision is deferred, not faked.

### API ↔ Next.js communication (Phase 2 as implemented)

Risk identified in audit: `NEXT_PUBLIC_API_URL` is consumed by the
browser **and** by Next.js server code, but the two contexts need
different URLs inside Docker (browser: host-reachable
`http://localhost:3001/api/v1`; SSR/optimizer inside a container:
`http://api:3001/api/v1`).

Spike evidence (Phase 1, isolated — no repo code changed, frontends not
dockerized):

1. **Build-time inlining is real.** The installed Next 16.4.6 docs state
   `NEXT_PUBLIC_*` values are "inlined into the JavaScript bundle during
   `next build`" (`environment-variables.md`, `self-hosting.md` in
   `node_modules/next/dist/docs`). A throwaway build of the storefront
   in a temp directory with `NEXT_PUBLIC_API_URL=http://localhost:3101/api/v1`
   confirmed it empirically: the baked URL was found in client chunks
   (`.next/static`) **and** server chunks (`.next/server`). The built
   app served `/es` with HTTP 200 from the host against the Docker API.
2. **Internal addressing works.** From an ephemeral container on the
   `newshub_backend` network, `http://api:3001/api/v1/health/ready`
   returned 200 — Compose DNS name resolution is sound.
3. **Host addressing works.** The published loopback port answered from
   the host, which is exactly the browser's path.

Implemented in Phase 2 (spike-decided B-lite same-origin strategy):

- `NEXT_PUBLIC_API_URL` remains the **browser** URL, supplied per
  environment as a build-arg (images are therefore environment-specific
  by construction). For the local Docker stack the storefront's baked
  value is its **own published origin** (`NEXT_PUBLIC_API_URL_STOREFRONT`
  host override in Compose), proxied to the API by the rewrite below.
- Server-only split implemented in
  `apps/storefront/src/lib/api.ts#getApiBase()`: SSR/pre-render consults
  runtime-only `API_INTERNAL_URL` (`http://api:3001/api/v1` in Compose),
  browser code keeps `NEXT_PUBLIC_API_URL`. On the host
  `API_INTERNAL_URL` is unset, so native development is unchanged. The
  dashboard has no server-side API calls (verified by grep; its only
  fetch layer is a client module), so it intentionally has no internal
  base. `API_INTERNAL_URL` is a runtime Compose env only — it is **not**
  set in the storefront builder stage (audit M-4).
- Image optimizer (the hard part, spike-proven): cover URLs are built
  from `API_PUBLIC_URL`, which locally derives from
  `STOREFRONT_HOST_PORT` — the storefront's own origin. Browser,
  dashboard previews and the optimizer all fetch
  `http://localhost:<storefrontPort>/api/v1/media/...`; inside the
  storefront container that is itself (container `PORT` equals the
  published port), and its `/api/v1/*` rewrite proxies to `api:3001`.
  Both the rewrite and the optimizer's local-IP allowance are gated by
  build env `NEXT_DOCKER_LOCAL_IMAGE_MODE=true`, which **only** the
  local Docker env sets (Compose passes it empty by default; native and
  Vercel builds never set it — verified: a native build's
  routes-manifest contains no internal rewrite). Rejected with evidence:
  `host.docker.internal` as public origin (unresolvable from the Windows
  host) and plain `localhost` upstreams (optimizer HTTP 400 in
  production mode, SSRF guard).
- `API_PUBLIC_URL` in production remains the real public API origin;
  with it, none of the Docker-local machinery activates.

Rejected alternatives: baking `http://api:3001/...` into
`NEXT_PUBLIC_API_URL` (breaks every browser fetch); `host.docker.internal`
as the baked value (unresolvable from host browsers); a same-origin
reverse-proxy rewrite (viable, but a bigger change than the server-only
base and deferred with the proxy decision).

### Single API replica

`deploy.replicas: 1` is documented in Compose because scheduling is an
in-process cron. Scaling the API requires extracting scheduling/workers
with leader election — explicitly out of scope and premature today.

## Alternatives considered

- **Alpine base:** rejected; musl complicates Prisma/sharp/argon2
  binaries for no measured benefit at this scale.
- **Auto-migrate in the API entrypoint:** rejected; hides failures, runs
  on every boot, and races with any future replica.
- **Bind-mounting the existing PostgreSQL data directory or
  `apps/api/storage`:** rejected; couples container state to host paths,
  OS and worktree, and risks the only copies of local data.
- **Centralizing all Dockerfiles under `infrastructure/docker/` with one
  root `.dockerignore`:** rejected; `.dockerignore` only applies at the
  build-context root, so per-app contexts need per-app ignore files.
  Co-locating `Dockerfile` + `.dockerignore` in `apps/api/` matches the
  official Next/API examples and keeps contexts minimal.
- **Docker secrets (`*_FILE`) now:** rejected for Phase 1; the
  application does not read file-based secrets, so it would add ceremony
  without effect.

## Risks and open points

- Frontend images are environment-specific due to build-time inlining;
  Phase 2 must tag accordingly and never reuse a dev image in production.
- The storefront image optimizer works locally via the same-origin
  rewrite (proven), but the container `PORT` must equal the published
  host port for its self-fetch; overriding only one side breaks images
  (documented in `compose.yaml`).
- Vercel compatibility of `output: 'standalone'` is **not verified**
  (gate P-4): native builds pass and Docker-only config is flag-gated,
  but no Vercel deployment has been run from this branch.
- `cap_drop: [ALL]` is applied to app services; PostgreSQL keeps default
  capabilities because its entrypoint manages data-directory ownership.
  `read_only: true` is deliberately **not** enabled until write needs
  are verified per service.
- Runtime image is large (~0.8 GB) due to sharp/Prisma; size work is
  deferred until it is measured to matter.
- Production hostnames, TLS terminination and registry/publication are
  undecided (`docs/deployment.md` marks the production topology not
  verified in-repo) and are not smuggled into Phase 1.
- `docs/getting-started.md` / `deployment.md` Docker sections belong to
  the Phase 2/5 documentation pass; this ADR plus `compose.yaml`
  comments and `.env.docker.example` are the Phase 1 documentation.

## Consequences

Phase 1 delivers an independently verifiable database + API slice with
the native environment untouched. Phase 2 (frontends + media population,
addendum below) builds on that stable network/volume/migration contract
without changing it.

## Addendum — Phase 2 as implemented (2026-12-12)

- Storefront and Dashboard run as standalone-output images
  (`output: 'standalone'` in both `next.config.ts`; `public/` +
  `.next/static` copied into the runtime stage; sharp is already in both
  lockfiles transitively, no new dependency). Native builds still pass
  with the new config; no Docker-internal URL is baked into native builds.
- Compose: frontends publish loopback-only on parameterized ports
  (`127.0.0.1`, defaults 3000/3002), join `edge` (storefront also
  `backend` for SSR/rewrite), non-root, `init`, `cap_drop` ALL,
  healthchecks (`/es`, `/login`), and **no** `depends_on` the API (both
  apps start without it; degradation semantics are the apps' own).
- Media: the four host files in `apps/api/storage` were copied into
  `newshub_media` with no-clobber semantics after baseline hash
  verification; destination SHA256s match byte-for-byte, ownership is
  `node:node`, originals untouched. No database dump was imported
  (P-5: empty Docker databases; one fixture article/user exists in the
  Docker DB only, created for validation).
- Host-override variables are symmetric and explicit:
  `NEXT_PUBLIC_API_URL_STOREFRONT` / `NEXT_PUBLIC_API_URL_DASHBOARD`;
  the in-app `NEXT_PUBLIC_*` names are unchanged.
- Verified locally: full-stack health, SSR `/es`+`/en` with API data,
  client search via same-origin, optimizer 200 resized, login/refresh
  via the published API, persistence across restart, native
  type-check/lint/build. **Not verified:** real Vercel deployment
  (P-4 gate) and browser-driven UI interaction; production origins,
  TLS/reverse proxy and image publishing remain deferred decisions.

## Addendum — Phase 4 production preparation (2026-12-12)

`compose.prod.yaml` is an override merged over the base file
(`-f compose.yaml -f compose.prod.yaml --env-file .env.production`):
PostgreSQL publishes no port, API/frontends bind loopback only for a
host-level reverse proxy (TLS termination is external by design — no
provider assumed), the Docker-local image mode is forced off, public
origins and baked `NEXT_PUBLIC_*` values are required from the
environment, and volumes are production-named
(`newshub_prod_pgdata`/`newshub_prod_media`, overridable for test
stacks). Two small API changes: production boot rejects known
placeholder `JWT_SECRET` values (dev/test behavior unchanged,
unit-tested), and Express `trust proxy` (one hop) activates only with
`TRUST_PROXY=true`. A backup/restore drill against the simulated
production stack (pg_dump via exec, media copy, SHA-256 both sides,
restore into an ephemeral scratch PostgreSQL: 15 migrations / 22
tables verified) is documented in `docs/runbooks/backup-restore.md`;
taking that backup before any migration against real data is now the
mandatory rule. Verified: simulated-production smoke (health, SSR,
login with `Secure` cookie, CORS, media upload) and the full Docker
E2E suite (64/64) on the final code. Still external by design: real
domains/DNS/certificates and the hosting choice itself.

## Addendum — Phase 3 E2E stack (2026-12-12)

`compose.e2e.yaml` is a standalone project (`newshub-e2e`) with its own
networks and explicitly named ephemeral volumes
(`newshub_e2e_pgdata`, `newshub_e2e_media`), publishing the native
harness ports 3210–3212 plus PostgreSQL on loopback 3213. A new `seed`
stage in the API Dockerfile reuses the existing `prisma/seed.ts`
against the hard-coded `newshub_e2e` database (name guards retained);
frontends use `:e2e` image tags because their public URLs are baked at
build time. Playwright runs on the host: `E2E_DOCKER=1` disables its
`webServer` and host-side migrate/seed while keeping the database-name
assertion, so every existing spec runs unchanged against the
containers (64/64 green including the new `docker-topology` spec that
proves health and same-origin image optimization in a browser).
`apps/e2e/scripts/e2e-docker.mjs` owns the lifecycle: port/env
preflight (never kills processes), `up --build --wait`, the suite, and
a `finally` cleanup whose `down -v` is gated on proving every declared
volume is `newshub_e2e_*` — the development project's volumes are
unreachable by construction. Native mode is unchanged; CI still runs
the native flow (migration to this stack is a separate decision).
Audit corrections: cleanup now runs on **every** failure path
(exceptions instead of `process.exit` inside the `try`, so a partial
`compose up` failure also cleans up), `SIGINT`/`SIGTERM` stop the
current step and clean up exactly once before exiting 130/143, spawn
and cleanup failures propagate to the wrapper's exit code without
masking the Playwright result, and `.env.e2e.docker` precedence over
the process environment is warned about by variable name.

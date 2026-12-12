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

> Status note: the Phase 1 subset (PostgreSQL, API image, one-shot migrate,
> compose base) is implemented and validated. The Next.js communication
> proposal is evidenced by spike but **not yet implemented** (Phase 2).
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

- Project name is pinned (`name: newshub`) and volumes use exact
  machine-unique names `newshub_pgdata` / `newshub_media`, so the saved
  state survives worktree changes.
- `backend` is deliberately **not** `internal: true` (webhook egress).
  PostgreSQL publishes nothing there; its only host publication is the
  loopback dev port. `edge` is reserved for Phase 2 frontends.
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

### API ↔ Next.js communication (spike result, Phase 2 proposal)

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

Proposal for Phase 2 (not yet implemented, needs its own approval):

- Keep `NEXT_PUBLIC_API_URL` as the **browser** URL, supplied per
  environment as a build-arg (images are therefore environment-specific
  by construction).
- Add a **server-only** internal base (e.g. `API_INTERNAL_URL`, not
  `NEXT_PUBLIC_`, hence read at runtime) consulted by
  `apps/storefront/src/lib/api.ts#getApiBase()` when
  `typeof window === 'undefined'`. Minimal, single-file change; on the
  host it falls back to `NEXT_PUBLIC_API_URL`, so the native flow is
  unchanged.
- `API_PUBLIC_URL` remains the browser/optimizer-facing absolute origin
  used to build cover URLs (`cover-url.ts`). In production it must be
  the public origin; locally the image-optimizer path needs the Phase 2
  spike follow-up because Next's production SSRF guard blocks local IPs
  (`apps/storefront/next.config.ts:39`).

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
- The storefront image optimizer fetching `API_PUBLIC_URL` covers from
  inside a container (local-IP SSRF guard) is unverified until Phase 2.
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
the native environment untouched. Phase 2 (frontends + media population)
can proceed against a stable network/volume/migration contract; the
spike proposal above is its gating decision.

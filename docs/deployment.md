# Deployment

Operational reference for Newshub environments, CI, builds, database
deployment, and rollback — describing **what exists now**, not what is
planned. Developer setup lives in `docs/getting-started.md`; security
controls are inventoried separately in `docs/security.md` (landed via
its own branch; if not yet merged, treat that file as pending). Authority order follows
`docs/source-of-truth.md` (implementation first).

## Overview

- Local development: four independent apps + a local PostgreSQL
  instance (non-default port `5433`).
- CI (`.github/workflows/ci.yml`): four independent quality-gate jobs
  (`api`, `storefront`, `dashboard`, `e2e`); **no deploy job**.
- Hosting: the storefront defaults to a Vercel URL, but **no Vercel
  project configuration, deploy workflow, or production topology is
  committed in this repository**. Anything outside the repo is marked
  `Not verified` below.
- There is **no dedicated staging environment** and **no documented
  automated rollback**.

## Environments

| Environment | Status | Evidence |
|---|---|---|
| Local development | EXISTS, configured | Per-app `.env.example`, ports below |
| Local Docker stack | EXISTS, configured | `compose.yaml` + `.env.docker.example` (ADR-018); loopback-only, independent volumes |
| Local E2E (Docker) | EXISTS, configured | `compose.e2e.yaml` (project `newshub-e2e`) via `apps/e2e/scripts/e2e-docker.mjs`; Playwright runs on the host against containers on ports 3210–3213 |
| CI (`ubuntu-latest` runners) | EXISTS, configured | `.github/workflows/ci.yml` |
| Vercel Preview | PARTIALLY CONFIGURED | CI status reports Vercel checks; no `vercel.json` or dashboard config in repo |
| Vercel Production | PARTIALLY CONFIGURED | Storefront default `SITE_URL` points at a `*.vercel.app` domain; no repo-side production config |
| Staging | NOT PRESENT | No dedicated staging environment is currently configured |

## Local Development

Per-app terminals (see `docs/getting-started.md` for setup):

| App | Dev | Build | Start | Port | Env file |
|---|---|---|---|---|---|
| API | `npm run dev` (`tsx watch src/main.ts`) | `tsc -p tsconfig.build.json` | `node dist/main.js` | `3001` (`PORT`, default) | `apps/api/.env` |
| Storefront | `npm run dev` (runs `build:locales` first) | `next build` (same pre-step) | `next start` | `3000` (Next default) | `apps/storefront/.env.local` |
| Dashboard | `npm run dev` (`next dev --port 3002`) | `next build` | `next start --port 3002` | `3002` | `apps/dashboard/.env.local` |

The API requires PostgreSQL plus `prisma migrate deploy`,
`prisma generate`, and `prisma:seed` before first use. Frontends
require `NEXT_PUBLIC_API_URL=http://localhost:3001/api/v1`; the
dashboard additionally uses
`NEXT_PUBLIC_STOREFRONT_URL=http://localhost:3000`, and local
dashboard development on `:3002` must override `DASHBOARD_URL`
(default `:3212`, the E2E origin) for cookie refresh CORS.

### PostgreSQL

- Local user-space instance on port **`5433`** (non-default), three
  databases: `newshub_dev`, `newshub_test`, `newshub_e2e`
  (`apps/api/.env.example`, `apps/e2e/.env.example`).
- A containerized alternative exists in-repo (Phase 1+2, ADR-018):
  `compose.yaml` runs PostgreSQL 17.11 + API + Storefront + Dashboard
  with named volumes (`newshub_pgdata`, `newshub_media`), loopback-only
  published ports (PostgreSQL on `127.0.0.1:55433` by default), and a
  one-shot `migrate` service. It is independent of the user-space
  instance above and never touches its data. The native instance
  remains the primary development database.
- CI differs intentionally: PostgreSQL installed via `apt` on port
  **`5432`** with databases `newshub_test` / `newshub_e2e`
  (`ci.yml`). Local vs CI ports are not unified and not tabulated
  anywhere else — this document is that tabulation.

## Production (Docker, single host)

`compose.prod.yaml` is an override merged over `compose.yaml`
(project `newshub-prod`, env `.env.production` — see
`.env.production.example`). It publishes **no** PostgreSQL port, keeps
API/frontends on loopback for a host-level reverse proxy, forces the
Docker-local image mode off, and requires every public origin from the
environment. Production images use `:prod` tags and must be built with
the production `NEXT_PUBLIC_*` values:

```bash
docker compose -p newshub-prod -f compose.yaml -f compose.prod.yaml \
  --env-file .env.production up -d --build --wait
```

What remains external to Docker (by design — no provider assumed):

- **Reverse proxy + TLS:** terminate HTTPS on the host (or a future
  proxy service) and forward each public domain to its loopback port
  (`www` → storefront, dashboard domain → dashboard, `api` domain →
  API). Pass `X-Forwarded-For`/`X-Forwarded-Proto` and set
  `TRUST_PROXY=true` **only** when exactly one trusted proxy hop sits
  in front of the API (throttler/login limits key on the client IP).
  No real domain/TLS has been verified yet.
- **Backups:** follow `docs/runbooks/backup-restore.md` (Docker
  section) — a verified dump + media copy is mandatory before any
  migration against real data. No automation exists yet.
- **Secrets:** `.env.production` stays on the host (gitignored);
  `JWT_SECRET` placeholders are rejected at boot in production.

## CI

Workflow `.github/workflows/ci.yml` (`pull_request` and `push` on
`main`; branch protection requires `api`/`storefront`/`dashboard`
checks; merges stay manual):

1. `checkout` → `setup-node` (**Node 24**, `npm ci` per app
   lockfile) → install PostgreSQL (api/e2e jobs only).
2. API job: `audit-gate` + `audit-filter-guard`, `lint`,
   `type-check`, `build`, unit tests, API e2e (with throwaway
   `MEDIA_DIR`).
3. Storefront/dashboard jobs: `audit-gate`, `lint`, `type-check`,
   `build`.
4. E2E job: installs all four apps, `lint`, `type-check`, Playwright
   Chromium install, full suite against isolated `newshub_e2e`
   (ports `3210-3212`).
5. No artifacts are uploaded; no deploy step exists.

## Vercel

- No `vercel.json`, no deploy workflow, and no Vercel environment
  variable definitions exist in the repository (`.gitignore` only
  excludes `.vercel/`).
- Storefront production URL default:
  `https://pre-advanced-websites-news-next.vercel.app`, overridable
  via `NEXT_PUBLIC_SITE_URL`
  (`apps/storefront/src/shared/config/site.ts`). The API base and
  image remote patterns derive from `NEXT_PUBLIC_API_URL`, so
  production must set it explicitly (see `next.config.ts`).
- Dashboard and API production hosting: **Not verified** in-repo.
- Preview deployments are reported as CI checks, but branch/PR
  triggers, preview env vars, and preview API connectivity are
  **not verifiable from this repository** — documented here as a
  limitation, not a fact.

## Environment Variables

| Category | Variable | Required | Scope |
|---|---|---|---|
| Database | `DATABASE_URL`, `TEST_DATABASE_URL`, `E2E_DATABASE_URL` | required | local + CI (different ports/hosts) |
| Database | `DATABASE_URL_UNPOOLED` | required for Prisma CLI commands only | local (same as `DATABASE_URL`) + future Neon prod (direct) |
| Auth | `JWT_SECRET` | required in prod (refuses boot); dev fallback + CI/E2E test placeholders | local + CI + E2E |
| Auth TTLs | `JWT_ACCESS_TTL_MIN` (15), `REFRESH_TTL_DAYS` (7) | optional | local |
| CORS/origins | `DASHBOARD_URL`, `STOREFRONT_URL`, `API_PUBLIC_URL` | required in prod (dev defaults) | local |
| Frontend | `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_STOREFRONT_URL`, `NEXT_PUBLIC_SITE_URL` | required in prod (dev defaults) | local |
| Throttling | `THROTTLE_DEFAULT_LIMIT` (1000) | optional | local + tests |
| Seed guard | `ALLOW_DESTRUCTIVE_SEED` | prod-only opt-in | operations |
| E2E identities | `E2E_*_EMAIL`, `E2E_*_PASSWORD` | required for E2E | CI + local E2E |

Secret values live only in gitignored local files or CI job env.
**Never commit real secrets.** See `docs/security.md` for the
security side of secrets handling.

## Database

- Schema: `apps/api/prisma/schema.prisma`; migrations:
  `apps/api/prisma/migrations/` (15 applied).
- Deploy path: `prisma migrate deploy` (forward-only; Prisma
  generates no down-migrations — rollback is manual SQL, and no
  per-migration rollback procedure is documented).
- Seed: `prisma:seed` (`tsx prisma/seed.ts`) truncates editorial
  tables; blocked in production without `ALLOW_DESTRUCTIVE_SEED=true`.
- Test databases: `newshub_test` (API jest e2e), `newshub_e2e`
  (Playwright; name asserted in `global-setup.ts`).
- Production migrations: **UNKNOWN** — no automation or procedure is
  committed in this repository.

### Database connection strategy (Neon)

Fase 2 defines the pooled/direct split for the future Neon Free deployment
(Prisma **6.19.3**, the version pinned in `apps/api/package-lock.json`):

| Operation | Connection |
|---|---|
| API runtime (Prisma Client) | **Pooled** — `DATABASE_URL` (Neon `-pooler` host) |
| Prisma Migrate CLI (`migrate dev` / `migrate deploy`) | **Direct** — `DATABASE_URL_UNPOOLED` via `directUrl` in `schema.prisma` |
| Local development | Local PostgreSQL: pooled == direct, both vars set to the same local URL |
| Docker / Docker E2E | No pooler: only `migrate` services set `DATABASE_URL_UNPOOLED` (same local URL); the API runtime service does not set it |
| Diagnostics needing a session (`pg_dump`, backup scripts) | **Direct** — pass the unpooled URL explicitly (e.g. `--database-url $DATABASE_URL_UNPOOLED`); `pg_dump` relies on `SET` and is unsafe through a transaction-mode pooler |
| Seed | Authorized environments only (existing production guard unchanged); runtime client, so the pooled URL applies |

Verified locally with Prisma 6.19.3 (no database was migrated):

- The **runtime does not require** `DATABASE_URL_UNPOOLED`: Prisma Client
  connects using `DATABASE_URL` only (proven by pointing the two variables at
  different unreachable ports — the error names the `DATABASE_URL` port).
- **Prisma CLI does require it**: `prisma validate`, `prisma generate` and
  `prisma migrate deploy` fail with P1012 ("Environment variable not found:
  DATABASE_URL_UNPOOLED") when it is missing. This is the enforcement that
  migrations cannot silently run through the pooled URL: with `directUrl`
  configured, the CLI always resolves the direct connection, and refuses to
  run without one instead of falling back to the pooled URL.
- Neon runs its pooler (PgBouncer) in **transaction mode**: session-level
  state (`SET`, temp tables, session advisory locks, SQL-level `PREPARE`) is
  not supported on pooled connections, which is exactly what Migrate's
  single-connection schema engine needs — hence direct for migrations.
  Runtime interactive `$transaction` blocks hold a pooled server connection
  for the transaction's duration; keep them short.
- Connection-string parameters: `sslmode=require` is required by Neon.
  `connection_limit`/`pool_timeout` are Prisma parameters for the pooled
  runtime URL (candidate starting point for a single small instance:
  `connection_limit=5&pool_timeout=20`, to confirm under load).
  `channel_binding=require` appears in Neon console connection strings; its
  acceptance by Prisma 6.19.3 is **not yet verified** against a real Neon
  branch — confirm in the spike and drop it if the engine rejects it.
  Do **not** add `pgbouncer=true` by default: current Prisma documentation
  recommends it only for PgBouncer < 1.21, and Neon's pooler advertises
  prepared-statement support (`max_prepared_statements` > 0); confirm in the
  spike.
- Extensions: the only extension the migrations install is `unaccent`
  (`20260911000000_unaccent`), used by accent-insensitive search. Neon's
  official extension table lists `unaccent` 1.1 as supported across
  PG14–PG19, installable with `CREATE EXTENSION` by the database owner
  (no superuser or pre-enabling step documented) — but actually enabling it
  on a real Neon branch during `migrate deploy` remains **pending
  validation** (no Neon account was created in this phase).
- Migration safety procedure for the future Neon deployment: (1) create/verify
  a manual snapshot or branch on Neon Free first; (2) run
  `prisma migrate deploy` (`npm run prisma:migrate:deploy` in `apps/api`)
  with `DATABASE_URL_UNPOOLED` set to the **direct** Neon URL and
  `DATABASE_URL` set to the pooled one; (3) never point either variable at
  the other kind of endpoint; (4) rollbacks stay manual SQL (forward-only).
- Neon Free limits (compute hours with mandatory scale-to-zero, storage,
  egress) are finite: the periodic scheduling tick (every minute while the
  API is awake) and readiness probes keep the compute warm, so usage must be
  monitored against the Free allowances with no card or upgrade. See the
  Fase 0 audit notes in the working history; do not assume permanent
  availability.

### Media storage (local / Tigris)

Fase 3 adds an S3-compatible provider behind the existing media storage
contract (`apps/api/src/modules/media/`), selected by `STORAGE_PROVIDER`:

| Provider | When | Configuration |
|---|---|---|
| `local` (default) | Development, Docker, E2E | `MEDIA_DIR` filesystem volume; unchanged behavior and keys |
| `s3` | Future Render Free deployment (ephemeral filesystem) | `S3_ENDPOINT` (default reference `https://t3.storage.dev`), `S3_REGION` (`auto`), `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` — all required, backend-only; startup fails fast naming missing variables, never falling back to local |

Contract (both providers): `save(bytes, ext, contentType) → key`,
`read(key)`, `exists(key)`, `remove(key)`, `deliver(key)`, `publicUrl(key)`.
Keys keep the historical server-generated format `<2-hex>/<uuid>.<ext>`, so
existing `media_assets.storage_key` values (and their PostgreSQL references)
work unchanged on either provider; no schema or migration changes. The old
`absolutePath()` is gone from the shared contract (it only ever served the
local file route): delivery is now the typed union
`file | bytes | redirect`, consumed explicitly by the media controller.

Flows:

- **Upload:** Dashboard → `POST /api/v1/media` (multer memory, 5 MB cap,
  sharp-validated real MIME) → `save()` writes the object with its
  `Content-Type` → PostgreSQL transaction creates the row + audit →
  on transaction failure the stored object is removed again (no orphan).
- **Read (public covers):** editorial payloads resolve `coverUrl()`; legacy
  `/images/…` keys still point at the storefront. With `s3` +
  `S3_DELIVERY=public-url` (default) covers link **directly** to
  `https://<bucket>.t3.tigrisbucket.io/<key>` (override with
  `S3_PUBLIC_BASE_URL`); the legacy route `GET /api/v1/media/:id/content`
  still works and answers 302 to that URL after a `HeadObject` existence
  check. With `S3_DELIVERY=proxy`, covers link to the API route and the API
  fetches the bytes from the (private) bucket and serves them — same route,
  same cache headers as local.
- **Delete:** reference check → DB row + audit in transaction **first** →
  object removal afterwards (idempotent `DeleteObject`; a failure leaves a
  harmless orphan object and is logged, never a dangling reference).

Access policy (target, to configure when the bucket exists):

- Writes/deletes: backend credentials only (`PutObject`/`DeleteObject` via
  the AWS SDK; no `ListObjects` is wired anywhere in the application).
- Reads: public **only** for objects in a public-read bucket. Per Tigris'
  official public-bucket documentation, anonymous object reads work on
  public buckets while anonymous **listing is disabled by default** (403) —
  exactly the required posture. Public objects are served from
  `*.t3.tigrisbucket.io` (also `tigrisfiles.io`/`tigrisblob.io`), **not**
  from the API endpoint `t3.storage.dev`; bucket names with dots break the
  wildcard certificate (use dot-free names or `S3_PUBLIC_BASE_URL` with a
  custom domain).
- **Limitation (verified in official docs):** Tigris requires
  payment-method verification to use public buckets for organizations
  created after 2026-05-18. Under the project's $0/no-card constraint a new
  organization may therefore be unable to enable public reads; `proxy`
  delivery against a private bucket is the documented fallback in that
  case. Presigned URLs are deliberately not the default for public covers
  (expiry breaks caching/SEO/`<img>` embedding).
- Free-tier allowances (official pricing): 5 GB Standard storage, 10K
  Class-A and 100K Class-B requests per month, egress always free.

Status (Fase 8): **validated against the real bucket** `newshub-media-prod`
(private, `S3_DELIVERY=proxy` decided for the first deployment — the
public-read path remains gated on Tigris' payment-method verification for
newer organizations, so the private bucket + API proxy is the sustainable
$0 choice today). Real SDK operations (Put/Head/Get/Delete + 404-after-
delete) and the full app flow (Dashboard upload → article cover →
Storefront via the API proxy route, bytes/hash verified) passed against
the real bucket and an isolated disposable PostgreSQL; every test object
was deleted afterwards. The E2E harness gained an opt-in S3 mode: when the
launching process exports `STORAGE_PROVIDER=s3` + `S3_*`, the E2E API
boots against the real bucket (credentials only in that process env);
unset keeps the historical local-storage behavior. Production
`media_assets` starts at 0 rows (no seed), so there is nothing historical
to migrate — future uploads create their objects and rows through the
normal flow, and the handful of dev-only local files are not copied.
The backend access key should be ReadWrite on this bucket only, with
Tigris' default allowed operations turned off (`no_default_allow`).

### Authentication, same-origin proxy and CSRF

Fase 4 solves refresh-cookie delivery across the free platform domains
(Dashboard `*.vercel.app`, API `*.onrender.com`) without a custom domain:

- **Proxy (Dashboard):** with `NEXT_PUBLIC_API_URL=/api/v1` the browser only
  talks to the Dashboard's own origin. `app/api/v1/[...path]/route.ts`
  forwards server-side to `API_PROXY_TARGET` (server-only runtime variable,
  validated absolute http(s) origin with no path; not a `NEXT_PUBLIC_*`).
  Query strings, bodies, statuses and `Set-Cookie` pass through; request
  and response headers are allowlisted (hop-by-hop, `Host`,
  `X-Forwarded-Host/Proto` dropped; `X-Forwarded-For` reduced to its first
  validated entry so API rate limiting still sees the end user behind the
  Render load balancer). Upstream failures become generic 502/503/504
  problem bodies — the upstream origin is never exposed to the client.
  Timeout defaults to 120 s to cover Render Free cold-start spin-up.
  This route handler is the single proxy mechanism (no rewrites are used).
- **Cookies (API):** one `nh_refresh` cookie, host-only (no `Domain`),
  `HttpOnly`, `Path=/api/v1/auth`, `SameSite=Lax`, `Secure` in production,
  `Max-Age` from `REFRESH_TTL_DAYS`. Because the browser now calls the
  Dashboard origin, `Lax` is correct same-site behavior — no
  `SameSite=None`, no shared-domain cookies, no third-party cookies.
  `clearCookie` on logout reuses the exact creation attributes.
- **CSRF (API):** `POST /auth/login|refresh|logout` are guarded by
  `CookieCsrfGuard`. Cookie-mode requests (no `Authorization: Bearer …`)
  must carry an `Origin` exactly matching `DASHBOARD_URL` or
  `STOREFRONT_URL` (the configured CORS allowlist — no wildcards, no
  `*.vercel.app`, no `null`) **and** `X-Requested-With: XMLHttpRequest`.
  Bearer-authenticated endpoints are exempt by design (not ambient
  credentials). In development, origin-less non-browser clients and
  loopback origins are allowed; in production the guard fails closed when
  no origin is configured. CORS itself is unchanged (the two exact
  origins, `credentials: true`) — the proxy path does not depend on it.
- **Storefront:** unchanged. It has no auth flow at all (public reading;
  its client calls carry no credentials) and keeps calling the API
  directly; it never shares cookies with the Dashboard.
- **Refresh concurrency:** unchanged — single-flight refresh in the
  Dashboard client, one retry after a 401 in `apiFetch`, server-side
  rotation with reuse detection (`revokeFamily`) untouched.

Local development keeps working two ways: absolute
`NEXT_PUBLIC_API_URL=http://localhost:3001/api/v1` (direct, default in
`.env.example`) or relative `/api/v1` + `API_PROXY_TARGET=http://localhost:3001`
(proxied, identical to the production topology).

Pending real-world validation (no deployment in this phase): actual
cookie behavior through the Vercel→Render proxy in Chrome/Firefox/Safari,
cold-start timing through the proxy, and settings of `API_PROXY_TARGET` /
`DASHBOARD_URL` / `STOREFRONT_URL` in the Vercel and Render projects.

### Render (API, Free)

Fase 5 prepares the API for a Render Free **web service** built from
`apps/api/Dockerfile` (multi-stage, digest-pinned `node:24-bookworm-slim`,
non-root `node` user, production-pruned dependencies, Prisma Client
generated in-image). Sources consulted 2026-12-13: Render Free
(<https://render.com/docs/free>), Docker (<https://render.com/docs/docker>),
Web Services/port binding (<https://render.com/docs/web-services>),
Health Checks (<https://render.com/docs/health-checks>), Compute Plans
(<https://render.com/docs/compute-plans>), Pricing
(<https://render.com/pricing>), Blueprint spec
(<https://render.com/docs/blueprint-spec>).

- **Blueprint:** the repo-root `render.yaml` describes the service
  deterministically — `runtime: docker`, `plan: free`, 1 instance,
  `dockerfilePath: ./apps/api/Dockerfile`, `dockerContext: ./apps/api`
  (the context the Dockerfile `COPY`s and `.dockerignore` expect),
  `healthCheckPath: /api/v1/health`, manual deploys
  (`autoDeployTrigger: "off"`), secrets via `generateValue`/`sync: false`.
  **Creating the service from it is still a manual step** (link the repo /
  Blueprint sync in the Render Dashboard, supply prompted values, pick a
  region near the Neon project — the reference omits `region`, so Render's
  default applies if left unset). Nothing in this repo deploys by itself.
- **Port:** Render assigns `PORT` dynamically (default 10000 if unset in
  the Dashboard). The API now resolves it at startup (`resolvePort`:
  unset → 3001 for local dev/Compose; present → validated integer
  1–65535, fail-fast otherwise) and binds explicitly on `0.0.0.0`.
  The Dockerfile no longer pins `PORT=3001`; Compose services set their
  own `PORT` for local topology. Three different ports to keep apart:
  the app's internal listen port (`$PORT`, 10000 on Render), the
  host-published port in local Compose (`127.0.0.1:3001`), and the
  platform-assigned Render port — only the first is the app's concern.
- **Health checks:** `GET /api/v1/health` is liveness only (process up, no
  dependencies) and is the path configured for Render. `GET /api/v1/health/ready`
  additionally does `SELECT 1` against PostgreSQL (Prisma is connected at
  boot or the process does not start); use it for external monitoring, not
  as the Render probe, so Neon scale-to-zero wake latency cannot flap the
  deploy. Neither endpoint touches object storage: the S3 provider holds
  no persistent connection, so bucket health is deliberately not probed
  (a `HeadObject` per probe would spend Class-B quota and couple liveness
  to Tigris for no benefit). Neither endpoint exposes connection strings
  or internals (generic problem envelopes).
- **Neon/Prisma (unchanged from Fase 2):** runtime uses the pooled
  `DATABASE_URL`; Prisma CLI uses `DATABASE_URL_UNPOOLED` via `directUrl`.
  There are **no automatic migrations at boot** (the API never runs
  `migrate deploy`) and **no seeds**. On Free, `preDeployCommand` is **not
  available** (paid plans only, per the Blueprint reference) and there are
  no one-off jobs or shell — so migrations stay a separate manual step,
  executed from a trusted operator environment against the **direct** Neon
  URL, never from the API container at startup. Order for the future
  deployment: (1) prepare Neon (project/branch + snapshot), (2) run
  `npm run prisma:migrate:deploy` in `apps/api` with `DATABASE_URL_UNPOOLED`
  set to the direct URL, (3) verify (`prisma migrate status`/health),
  (4) only then deploy/restart the API on Render. Rollback of a bad deploy
  is Render's rollback to the previous build; schema rollbacks remain
  manual forward-fixes/snapshot restore on Neon.
- **Tigris (unchanged from Fase 3):** `STORAGE_PROVIDER=s3` is required on
  Render — the local filesystem provider would lose uploads on every
  spin-down/redeploy. With `S3_DELIVERY=public-url` (default) covers link
  directly to `https://<bucket>.t3.tigrisbucket.io/<key>`; with `proxy`
  the API streams bytes through `/api/v1/media/:id/content` (private
  bucket, more Render bandwidth). **Open decision:** Tigris requires
  payment-method verification for public buckets in organizations created
  after 2026-05-18; if public reads cannot be enabled under the $0/no-card
  constraint, deploy with `S3_DELIVERY=proxy`. Credentials are
  backend-only env vars; the API fails fast at boot if the S3 config is
  incomplete and never logs secrets (log audit: the only
  console output is startup/config-gate messages and the global filter's
  server-side `[unhandled]` error log — HTTP responses stay generic).
- **Proxy/cookies/CSRF (unchanged from Fase 4):** the Dashboard reaches
  the API same-origin through its Vercel Route Handler
  (`API_PROXY_TARGET` is a Dashboard-side server variable, not set on
  Render). Render only needs the exact `DASHBOARD_URL`/`STOREFRONT_URL`
  origins for CORS + CSRF and `API_PUBLIC_URL` set to its own public
  `*.onrender.com` origin (the media-route base in `proxy`/local modes).
- **`TRUST_PROXY` (audited, decision documented as pending):** the code
  maps `TRUST_PROXY=true` to Express `trust proxy = 1` (exactly the first
  hop — verified by unit test; any other value means no trust). The real
  chain has *two* potential hops for Dashboard traffic (browser → Vercel
  proxy → Render load balancer → app) and *one* for direct Storefront
  traffic (browser → Render LB → app). With trust=1 the app correctly
  resolves the client IP for direct traffic; for proxied traffic it will
  resolve the Vercel egress IP (shared across Dashboard users), which
  makes login/refresh throttles per-egress rather than per-user — the
  conservative failure mode (no spoofable trust), acceptable at portfolio
  scale. Raising the hop count to 2 would let direct clients spoof
  `X-Forwarded-For` to evade throttling, so it must **not** be done by
  intuition: during the first real deployment, inspect the forwarded
  chain as actually received (Render LB behavior + Vercel egress) and only
  then adjust consciously. `TRUST_PROXY=true` is set in `render.yaml`;
  booting logs a one-line confirmation (no values).
- **Shutdown:** Nest shutdown hooks are enabled, so Render's SIGTERM runs
  module teardown (Prisma disconnect) before its grace period expires.
- **Free-plan limits that shape this deployment** (official docs): 0.1 CPU
  / 512 MB RAM; spin-down after 15 min idle (cron ticks pause, first
  request pays ~1 min cold start — no keep-alive pings are used); 750
  instance-hours/month per workspace (suspends all Free web services when
  exhausted); 5 GB/month included outbound bandwidth and 500 build
  pipeline minutes on the Hobby workspace tier — **without a payment
  method, exceeding them suspends/disables instead of billing**; ephemeral
  filesystem (hence Tigris); no shell/one-off jobs/persistent disks on
  Free; possible suspension for unusually high service-initiated outbound
  traffic. Logs are retained 7 days on the Hobby tier.

Manual configuration checklist for the future deployment (no step was
executed in Fase 5): create the service from `render.yaml` (region near
Neon), supply the `sync: false` values (Neon pooled+direct URLs, the two
Vercel origins, the API's own public URL, Tigris bucket/keys/delivery),
run migrations against Neon (direct) **before** the first deploy, then set
the Dashboard's `API_PROXY_TARGET` and both frontends' `NEXT_PUBLIC_*`
values (Vercel phase), and validate cold-start, login/refresh/logout
through the proxy, and an upload round-trip end to end.

### Vercel (Storefront + Dashboard, Hobby)

Fase 6 prepares both frontends for **separate** Vercel Hobby projects (no
project exists yet; nothing was deployed). Official sources consulted
2026-12-13: Hobby plan (<https://vercel.com/docs/plans/hobby>), function
duration (<https://vercel.com/docs/functions/configuring-functions/duration>),
environments and env vars (<https://vercel.com/docs/deployments/environments>,
<https://vercel.com/docs/environment-variables>), monorepos
(<https://vercel.com/docs/monorepos>), Next.js framework docs
(<https://vercel.com/docs/frameworks/nextjs>) and regions
(<https://vercel.com/docs/regions>). Hobby usage terms limit the plan to
personal/non-commercial use — satisfied by this project's confirmed
status; no upgrade is recommended or needed for any feature used here.

**Monorepo shape (verified against this repo):** there is deliberately no
root `package.json`/workspaces and no root lockfile; each app carries its
own `package-lock.json`. That makes each app its own install/build unit,
which is exactly how Vercel monorepo projects work when Root Directory is
set: Vercel installs and builds inside that directory using its lockfile,
and the workspace root resolves to the app directory (its lockfile is the
nearest one). No `vercel.json` is needed — Next.js detection plus these
project settings are sufficient, and a root `vercel.json` would only risk
contradicting them. Do not set a custom Output Directory (the Next.js
preset manages `.next`); leave Framework Preset on Next.js detection.

| Setting | Storefront project | Dashboard project |
|---|---|---|
| Root Directory | `apps/storefront` | `apps/dashboard` |
| Install Command | default (`npm install` in Root Directory, its lockfile) | default (same) |
| Build Command | default (`npm run build` = locales + `next build`) | default (`next build`) |
| Output Directory | default (preset-managed) | default (preset-managed) |
| Node.js Version | 24.x (match CI/Docker; set in project settings) | 24.x (same) |
| Function region | choose near Render/Neon regions when creating (project setting; code pins none) | same choice as Storefront |

**Storefront environment (Production scope):**
`NEXT_PUBLIC_API_URL=https://<api>.onrender.com/api/v1` (absolute, set
**before** building — it is inlined; changing it later requires a new
deployment), `NEXT_PUBLIC_SITE_URL=https://<storefront>.vercel.app`
(HTTPS canonical origin), and — only in Tigris `public-url` mode —
`NEXT_PUBLIC_MEDIA_BASE_URL=https://<bucket>.t3.tigrisbucket.io` matching
the API's `S3_PUBLIC_BASE_URL`. The build fails fast if the first two are
missing/invalid (Fase 1). Runtime server code uses the same inlined
public URL (no `API_INTERNAL_URL` on Vercel; SSR/ISR fetch the Render API
directly, including its ~1 min cold start on first hit after idle).

**Dashboard environment (Production scope):**
build-time `NEXT_PUBLIC_API_URL=/api/v1` and
`NEXT_PUBLIC_STOREFRONT_URL=https://<storefront>.vercel.app` (the latter
only for legacy `/images/…` previews); **runtime** server-only
`API_PROXY_TARGET=https://<api>.onrender.com` (never `NEXT_PUBLIC_*`;
read per request by the Route Handler, so changing it needs no rebuild).
The catch-all Route Handler runs on Node.js with an explicit
`maxDuration = 180`: Hobby functions default/max at 300 s (official
duration table, fluid compute), our proxy aborts upstream at 120 s to
cover Render's ~1 min cold start, and waiting on I/O does not consume
Active CPU. Streaming responses, `fetch`, abort signals and multi-value
`Set-Cookie` are all supported in that runtime (validated locally with
mocks; real Vercel behavior pending first deployment).

**Images (Storefront):** `next.config.ts` allows exactly two origins:
the API host derived from `NEXT_PUBLIC_API_URL` with pathname
`/api/v1/media/**` (proxy mode / API-served covers) and, when
`NEXT_PUBLIC_MEDIA_BASE_URL` is set, that single HTTPS host with
`/**` (Tigris public-url mode). No wildcards, no HTTP in production.
Legacy `/images/…` paths are local assets and need no pattern. Plain
`<img>` usages (a few editorial components) load Tigris URLs directly in
either mode. **Pending real validation:** whether Tigris public reads can
be enabled without payment-method verification (see Fase 3/5 notes) —
if not, deploy with `S3_DELIVERY=proxy` and leave the media base unset.

**Production vs previews:** production origins are fixed values
(`DASHBOARD_URL`/`STOREFRONT_URL` on the API, the two `*.vercel.app`
project domains) — never `*.vercel.app` patterns. Preview deployments
get unique hostnames that are deliberately **not** allowlisted: a
Dashboard preview calling the production API through its proxy will be
rejected by the CSRF guard (fail-closed), and a Storefront preview's
client-side search calls will fail CORS while its SSR reads still work.
Recommended project posture: disable automatic preview deployments for
the Dashboard (or accept previews as build-only smoke checks), and treat
any preview that needs auth as a separate explicitly-configured
environment (its own origins added to the API for that purpose — never a
wildcard). This keeps previews from mutating production or weakening
CSRF. Hobby includes Deployment Protection options if previews are ever
enabled.

**Rollback:** Vercel instant rollback to the previous deployment per
project (dashboard Deployments → promote previous); remember that
`NEXT_PUBLIC_*` values are baked per deployment, so changing them means
building a new deployment, not editing a running one. Pairs with
Render's rollback and Neon snapshot restore from the earlier sections.

**Manual checklist (no step executed in Fase 6):** create both projects
with the settings above and Node 24.x; set Production-scope env vars; for
the Dashboard also set runtime `API_PROXY_TARGET`; disable/constrain
previews per above; deploy Storefront first (its domain becomes
`STOREFRONT_URL`), then Dashboard (its domain becomes `DASHBOARD_URL` and
the target of `API_PROXY_TARGET` chain), then verify: storefront pages
with real API data + Tigris/proxy images, dashboard login→refresh→logout
through the proxy in a real browser, and cold-start behavior after idle.

## Build and Start

- Development: `tsx watch` (API) / `next dev` (frontends, storefront
  with `build:locales` pre-step).
- Build: `tsc -p tsconfig.build.json` (API) / `next build`
  (frontends).
- Production start: `node dist/main.js` (API) / `next start`
  (frontends, dashboard on `:3002`).
- CI builds all three JS apps on every PR/push to `main`.

## Health and Readiness

The API exposes (prefix `/api/v1`, throttling skipped):

- `GET /health` — liveness, process alive, no dependencies.
- `GET /health/ready` — readiness, `SELECT 1` against PostgreSQL;
  `503 Database unreachable` when the database is down
  (`apps/api/src/health/health.controller.ts`).

Frontends expose no health/readiness endpoints of their own.

## Production

Only verified facts: the storefront resolves its public URL from
`NEXT_PUBLIC_SITE_URL` with a `*.vercel.app` default. API/dashboard
production URLs, databases, triggers, secrets, and migration
procedure are **Not verified** from this repository.

## Preview

Preview deployments appear as CI checks, but triggers, env wiring,
and API connectivity cannot be verified in-repo. Do not assume
preview behaves like production.

## Rollback

| Layer | Status |
|---|---|
| Application (Vercel) | UNKNOWN in-repo (no config committed; platform-level instant rollback, if enabled there, is outside this repo) |
| Git revert | MANUAL (available via history; no documented procedure) |
| Database migrations | MANUAL, PARTIAL (forward-only `migrate deploy`; per-migration notes only in `data-model-physical-plan.md`; no tested down path) |
| Configuration | MANUAL (env files / CI job env; no versioned promotion) |

Rollback as a whole: **Known limitation** — no documented automated
rollback exists.

## Known Limitations

- No dedicated staging environment.
- No documented automated rollback (app, database, or config).
- Production topology, URLs (except the storefront default),
  secrets, and migration procedure are not defined in-repo.
- Vercel project settings and preview wiring are not verifiable
  from the repository.
- CI and local PostgreSQL ports differ (`5432` vs `5433`) without a
  shared environments table (this document now serves as the record).
- Frontends have no health/readiness endpoints (Docker healthchecks
  probe `/es` and `/login` instead).
- Vercel compatibility of the new `output: 'standalone'` config is not
  yet verified by a real deployment (gate P-4 in
  `docs/docker/phase-2-plan.md`); native builds pass and all
  Docker-only behavior is behind `NEXT_DOCKER_LOCAL_IMAGE_MODE`, which
  Vercel builds never set.
- `DASHBOARD_URL` default targets the E2E origin; local dev must
  override it (fragile if forgotten).

## Source References

- `apps/api/package.json`, `apps/storefront/package.json`,
  `apps/dashboard/package.json`, `apps/e2e/package.json`
- `apps/api/.env.example`, `apps/storefront/.env.example`,
  `apps/dashboard/.env.example`, `apps/e2e/.env.example`
- `.github/workflows/ci.yml`
- `apps/api/src/main.ts`, `apps/api/src/app.module.ts`,
  `apps/api/src/health/health.controller.ts`
- `apps/storefront/next.config.ts`,
  `apps/storefront/src/shared/config/site.ts`
- `compose.yaml`, `.env.docker.example`, `apps/api/Dockerfile`,
  `apps/storefront/Dockerfile`, `apps/dashboard/Dockerfile`,
  `docs/adr/ADR-018-docker-topology.md`,
  `docs/docker/phase-2-plan.md`
- `apps/e2e/playwright.config.ts`, `apps/e2e/global-setup.ts`,
  `apps/e2e/scripts/pretest.cjs`
- `docs/getting-started.md`,
  `docs/source-of-truth.md`,
  `docs/runbooks/backup-restore.md`

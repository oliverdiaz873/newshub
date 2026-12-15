# Deployment

Operational reference for Newshub environments, CI, builds, database
deployment, and rollback — describing **what exists now**, not what is
planned. Developer setup lives in `docs/getting-started.md`; security
controls are inventoried in `docs/security.md`. Authority order follows
`docs/source-of-truth.md` (implementation first).

Production panel settings (Render, Vercel, Neon) are not committed in
this repository. Facts below are labelled by evidence:

- **Verified in repo** — present in code/config on `main`.
- **Verified by read-only check 2026-12-14** — the production URLs
  responded that day (API `GET /api/v1/health` → `ok`, `GET
  /api/v1/health/ready` → `ready`; storefront home rendered published
  content in Spanish; dashboard login page loaded its shell). A
  one-day check is a snapshot, not a permanent guarantee.
- **Confirmed by the project owner (2026-12-15)** — Render production
  variables for Tigris are set (`STORAGE_PROVIDER=s3`,
  `S3_BUCKET=newshub-media-prod`, `S3_ENDPOINT`, `S3_REGION=auto`,
  keys present; values never recorded here), the deployed commit
  includes PR #93, production uploads through the Dashboard were
  tested and load correctly, and the Dashboard build variable
  `NEXT_PUBLIC_STOREFRONT_URL` was corrected and redeployed. Owner
  confirmation is labelled as such wherever used below; it is not a
  repo-backed fact.
- `NOT VERIFIED` — reported by the project owner or implied by the
  running services, but not confirmable from this repository in this
  phase (no panel access). Never treat these as repo-backed facts.

## Production topology (current)

![Newshub production deployment architecture diagram](architecture/deployment-architecture.svg)

| Service | Where it runs | URL | Evidence |
|---|---|---|---|
| API (`apps/api`, NestJS + Prisma) | Render web service, Docker image from `apps/api/Dockerfile` | <https://newshub-mc3o.onrender.com> | URL verified by read-only check 2026-12-14; Dockerfile CMD is `node dist/main.js` (repo) |
| Storefront (`apps/storefront`, Next.js) | Vercel | <https://newshub-web-two.vercel.app> | URL verified by read-only check 2026-12-14; no Vercel config in repo |
| Dashboard (`apps/dashboard`, Next.js) | Vercel | <https://newshub-dashboard-blue.vercel.app> | URL verified by read-only check 2026-12-14; no Vercel config in repo |
| Database (PostgreSQL) | Neon project `newshub-prod`, branch `production` | — (connection string is a secret env value) | Project/branch confirmed by owner + verified by read-only SELECT inventory 2026-12-15 (42 published articles, 3 opinions, 43 `media_assets` rows); connection-string form `NOT VERIFIED` from this repo |

Each app deploys independently. CI has **no deploy job** (see
[CI](#ci)); deploys are triggered by the hosting platforms over the
repository (Git-integration and trigger settings live in the panels —
`NOT VERIFIED`):

```text
Readers ──▶ Storefront (Vercel) ──HTTPS──▶ API (Render) ──▶ Neon PostgreSQL
Editors ──▶ Dashboard (Vercel) ──HTTPS──▶ Dashboard /api/v1 proxy ──▶ API (Render)
                                              │
                        (server-only API_PROXY_TARGET env var)
```

- **Storefront → API:** server/client fetches use `NEXT_PUBLIC_API_URL`
  (build-time; already includes `/api/v1`). The code fallback default
  in `apps/storefront/src/shared/config/site.ts` is a legacy
  `pre-advanced-websites-news-next.vercel.app` URL and is **not** the
  production URL above; production must set `NEXT_PUBLIC_SITE_URL`
  explicitly in Vercel (panel value not in this repo; its effect —
  canonical/Open Graph/sitemap on the production domain — verified by
  read-only checks 2026-12-14).
- **Dashboard → API:** production uses the same-origin proxy
  (`apps/dashboard/app/api/v1/[...path]/route.ts` →
  `apps/dashboard/shared/api/proxy.server.ts`): the browser calls the
  dashboard's own `/api/v1/...` (`NEXT_PUBLIC_API_URL=/api/v1` at build
  time) and Next.js forwards server-side to `API_PROXY_TARGET` (a
  server-only runtime variable). This keeps the `SameSite=Lax` refresh
  cookie first-party. If `API_PROXY_TARGET` is missing/invalid, the
  proxy returns `503 proxy_not_configured`. Its presence in production
  was verified by behavior (the proxy forwards `/api/v1/health`
  successfully, read-only check 2026-12-14); the panel value itself
  is not recorded in this repo.
- **API → database:** Prisma reads `DATABASE_URL` (see
  [Database](#database)). On `main` the schema declares only
  `url = env("DATABASE_URL")` — there is no `directUrl` /
  `DATABASE_URL_UNPOOLED` split in the shipped code. That pooled/
  unpooled split (unrelated to storage) still exists only on the
  unmerged `feat/render-free-deployment` changes discussed under
  [Render](#render-api); the Tigris storage from that work was
  implemented separately and merged via PR #93.

## Overview

- Local development: four independent apps + local PostgreSQL
  (non-default port `5433`), or the optional local Docker stack.
- CI (`.github/workflows/ci.yml`): four independent quality-gate jobs
  (`api`, `storefront`, `dashboard`, `e2e`); **no deploy job**, no
  artifact uploads, **no Prettier step**.
- Production: Render (API) + Vercel (frontends) + Neon (database), per
  the table above. No `vercel.json` and no applied Render Blueprint
  are committed on `main`; `render.yaml` at the repo root is a
  **prepared, not applied** Blueprint (see [Render](#render-api)).
- There is **no dedicated staging environment** and **no documented
  automated rollback**.

## Environments

| Environment | Status | Evidence |
|---|---|---|
| Local development | EXISTS, configured | Per-app `.env.example`, ports below |
| Local Docker stack | EXISTS, configured | `compose.yaml` + `.env.docker.example` (ADR-018); loopback-only, independent volumes |
| Local E2E (Docker) | EXISTS, configured | `compose.e2e.yaml` (project `newshub-e2e`) via `apps/e2e/scripts/e2e-docker.mjs`; Playwright runs on the host against containers on ports 3210–3213 |
| CI (`ubuntu-latest` runners) | EXISTS, configured | `.github/workflows/ci.yml` |
| Production (Render + Vercel + Neon + Tigris) | EXISTS (URLs verified 2026-12-14; Tigris configured per owner confirmation 2026-12-15) | Table above; panel details beyond the confirmed variables `NOT VERIFIED` from this repo |
| Vercel Preview | `NOT VERIFIED` | No `vercel.json`, deploy workflow, or preview settings in repo; triggers/env wiring cannot be confirmed from the repository |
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
- A containerized alternative exists in-repo (ADR-018):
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
- Production uses Neon PostgreSQL (see production table above). Which
  connection string form (pooled or direct) production passes as
  `DATABASE_URL` is `NOT VERIFIED` from this repo.

## Production (Docker, single host) — alternative topology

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

This is a self-hostable alternative topology, **not** the current
production deployment (Render + Vercel + Neon, above). What remains
external to Docker (by design — no provider assumed):

- **Reverse proxy + TLS:** terminate HTTPS on the host and forward
  each public domain to its loopback port (`www` → storefront,
  dashboard domain → dashboard, `api` domain → API). Pass
  `X-Forwarded-For`/`X-Forwarded-Proto` and set `TRUST_PROXY=true`
  **only** when exactly one trusted proxy hop sits in front of the API
  (throttler/login limits key on the client IP).
- **Backups:** follow `docs/runbooks/backup-restore.md` (Docker
  section) — a verified dump + media copy is mandatory before any
  migration against real data. No automation exists.
- **Secrets:** `.env.production` stays on the host (gitignored);
  `JWT_SECRET` placeholders are rejected at boot in production.

## CI

Workflow `.github/workflows/ci.yml` triggers on `pull_request` to
`main` and on `push` to `main` (branch protection requires
`api`/`storefront`/`dashboard` checks, per the workflow header;
merges stay manual). It runs **no deploy step** and uploads **no
artifacts**; there is **no Prettier step** (Prettier is not a
dependency of any app on `main`). Per job (Node 24, `npm ci` from each
app's lockfile):

1. `api`: PostgreSQL install → `audit-gate` + `audit-filter-guard` →
   `lint` → `type-check` → `build` → unit tests (`npm test`) → API
   e2e (`npm run test:e2e`, throwaway `MEDIA_DIR`).
2. `storefront` / `dashboard`: `audit-gate` → `lint` → `type-check` →
   `build`.
3. `e2e`: PostgreSQL install → install all four apps → `lint` →
   `type-check` → Playwright Chromium install → full suite (`npm
   test`) against isolated `newshub_e2e` (ports `3210-3212`).

Successful CI on `main` validates the code; it does not deploy it.
Post-deploy verification is manual (see
[Post-deploy checks](#post-deploy-checks)).

## Render (API)

The production API runs on Render at
<https://newshub-mc3o.onrender.com> (URL verified 2026-12-14). The
service builds the multi-stage Docker image in `apps/api/Dockerfile`
(context `apps/api`, final `CMD ["node", "dist/main.js"]`), listens on
the platform-provided `PORT` (falling back to `3001` locally — the
current `main.ts` reads `process.env.PORT`), and answers health checks
at `/api/v1/health`. Per owner confirmation (2026-12-15), the deployed
commit includes PR #93 and the Tigris variables are set in the panel
(names in [Environment Variables](#environment-variables); values
never recorded here). Service name, plan, region, and deploy trigger
in the panel remain `NOT VERIFIED` from this repo.

### `render.yaml` — prepared, NOT applied

The original `render.yaml` was introduced by commit `94b091b`
("chore(deploy): prepare Newshub for Render Free") on branch
`feat/render-free-deployment`; that branch/commit was **not** merged
as-is. It also changes unrelated application code
(`DATABASE_URL_UNPOOLED` + Prisma `directUrl`, a cookie-CSRF guard,
dashboard/storefront build guards, an older deployment doc). The
storage part was re-implemented in adapted form and merged via
PR #93 (merge commit `5edb69b`), while the `DATABASE_URL_UNPOOLED`
split remains only on that unmerged branch. Copied verbatim, the
original Blueprint would therefore still misdescribe the shipped
code:

| Blueprint item on `feat/render-free-deployment` | `origin/main` reality |
|---|---|
| `DATABASE_URL_UNPOOLED` (`sync: false`) + Prisma `directUrl` | Schema declares only `DATABASE_URL` (`apps/api/prisma/schema.prisma`); the variable is never read |
| `STORAGE_PROVIDER=s3`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_DELIVERY`, `S3_PUBLIC_BASE_URL`, … | **Implemented on `main` via PR #93 in adapted form:** private bucket, proxy delivery only — no `S3_DELIVERY`/public-URL modes — with `S3_TIMEOUT_MS` (see [Media storage](#media-storage-tigris)). Production variables confirmed set by the owner (2026-12-15); the Blueprint itself remains **not synced** |
| Service `name: newshub-api` | Production host is `newshub-mc3o.onrender.com`; whether the panel service is named `newshub-api` (with a suffixed subdomain) is `NOT VERIFIED` |
| `autoDeployTrigger: "off"`, `JWT_SECRET` with `generateValue: true` | Panel values `NOT VERIFIED`; a Blueprint sync that changed the trigger or regenerated the JWT secret would alter the running service |

The `render.yaml` now at the repo root is a **prepared replacement
adapted to the shipped code** (merged with PR #93): derived from that
branch file with `DATABASE_URL_UNPOOLED` and the public-delivery
modes removed, `JWT_SECRET` changed to a prompted (`sync: false`)
secret, and the storage variables the merged code requires in
production declared (`STORAGE_PROVIDER=s3`, `S3_ENDPOINT`,
`S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` — see
[Environment Variables](#environment-variables)). It declares only
variables the API actually reads. The file itself remains **prepared,
NOT applied**: the production variables were set in the Render panel
(owner-confirmed 2026-12-15), not by syncing this Blueprint.

> **Do not sync this Blueprint until the Render panel has been checked
> by a human.** Syncing a Blueprint can create a *new* service (if the
> defined name does not match the existing service), change the deploy
> trigger (`autoDeployTrigger: "off"`), or prompt for/rotate secrets.
> Before any sync: confirm the existing service's name, plan, region,
> and deploy trigger in the panel; confirm every env-var *name* below
> matches what production already sets; and decide explicitly whether
> `autoDeployTrigger` should be `"off"` (manual deploys after a
> migration step) or `"commit"`. This phase prepared and reviewed the
> file only — no Blueprint was synced and nothing was changed in
> Render.

### Media storage (Tigris)

Uploads on `main` before PR #93 were written to the local filesystem
under `MEDIA_DIR` (Docker image default `/data/media`), which does
not survive redeploys/restarts on an ephemeral-filesystem platform.
PR #93 (merge commit `5edb69b`, 2026-12-15) merged the durable store
behind the same `MediaStorage` contract
(`apps/api/src/modules/media/`); per owner confirmation the
production variables are set and production uploads through the
Dashboard were tested loading correctly. The two Newshub buckets are
`newshub-media-prod` (production) and `newshub-media-dev`
(development/smoke-test only — never used by Render production):

- **Production (`STORAGE_PROVIDER=s3`):** S3-compatible object store
  (Tigris: endpoint `https://t3.storage.dev`, region `auto`) with a
  **private bucket**. The API signs requests server-side (SigV4,
  implemented in-tree with `node:crypto` + `fetch`, no new dependency;
  per-request timeout via `S3_TIMEOUT_MS`, default 15000 ms).
  Credentials are backend-only env vars; `S3_ENDPOINT` must be https
  (http only for loopback in development) and must not embed
  userinfo. Objects are read back only through the existing public
  route `GET /api/v1/media/:id/content`, which proxies the bytes with
  unchanged headers — Dashboard previews and Storefront published
  covers keep working with unchanged URLs. No public bucket URLs and
  no presigned URLs are minted (presigned expiry would break
  long-lived published `<img>`/social/SEO consumers). With
  `NODE_ENV=production` the API refuses to boot without
  `STORAGE_PROVIDER=s3` complete — it never silently falls back to
  ephemeral disk. **Real-bucket compatibility verified 2026-12-15:**
  a smoke test against the development bucket `newshub-media-dev`
  passed PUT/HEAD/GET/DELETE with SHA-256 comparison, SigV4 region
  `auto`, anonymous-access denial (403 unauthenticated), and the real
  `S3StorageService` integration; production uploads through the
  Dashboard were also tested loading correctly (owner-confirmed).
  Unit tests additionally use a simulated transport and the official
  SigV4 test vectors.
- **Access model (important):** a private bucket does **not** provide
  per-publication authorization. The content route is a public
  capability-by-UUID route: anyone holding the URL of an
  uploaded-but-unpublished (draft) image can fetch it, exactly as
  with the previous local provider. The private bucket only removes
  direct bucket access/listing. Restricting reads by publication
  state would change Dashboard preview and anonymous Storefront
  rendering contracts and is deferred as a separate decision.
- **Consistency:** there is no distributed transaction between
  PostgreSQL and S3. Upload compensates by deleting the just-stored
  object when the DB transaction fails (ambiguous PUT failures log
  the object key so it can be located/removed); delete removes the DB
  row (transaction + audit) first and then the object, logging a
  possible harmless orphan on failure.
- **Pre-existing local objects are NOT migrated automatically.**
  Before switching an environment from `local` to `s3`, inventory
  `media_assets` (`SELECT id, storage_key FROM media_assets`) and,
  for rows referenced by content, copy the files from `MEDIA_DIR`
  into the bucket preserving their exact keys; otherwise those images
  will 404 after the switch. In current production every published
  cover is a legacy `/images/...` storefront path, so no published
  content depends on local uploads; unpublished uploaded assets, if
  any exist, must be inventoried by an operator with DB access.
  Legacy `/images/...` keys remain storefront-served static paths
  and are never migrated.
- **Local/E2E (default outside production):** filesystem under
  `MEDIA_DIR` (default `./storage`), unchanged legacy behavior.

**Mandatory deployment order (Render):**

1. Create/confirm the **private** bucket and its credentials.
2. Set `STORAGE_PROVIDER=s3` + all `S3_*` variables on the API
   service (names only here; values in the panel) and, when switching
   an environment that ran `local`, complete the object copy above.
3. Verify the variables are present/complete in the panel.
4. Only then deploy the code that requires the provider — deploying
   first crashloops the API (`NODE_ENV=production` in the image +
   fail-fast config) until the variables exist.
5. Verify upload, read-back and persistence (restart/redeploy the
   API and re-fetch the media URL) plus Dashboard/Storefront
   rendering before closing the rollout.

### Free-plan behaviour

The dashboard proxy aborts upstream calls after 120 s explicitly to
cover Render Free cold-start spin-up (~1 min)
(`apps/dashboard/shared/api/proxy.server.ts`), and the dashboard
function cap is 180 s. Expect cold-start latency after idle periods on
the free plan (plan confirmed by the project owner, 2026-12-15;
region/trigger details in the panel remain `NOT VERIFIED` here).

## Vercel (frontends)

- No `vercel.json`, no deploy workflow, and no Vercel environment
  variable definitions exist in the repository (`.gitignore` only
  excludes `.vercel/`). Project names, Git triggers, preview settings,
  and env values live in the Vercel panels — `NOT VERIFIED` here.
- **Storefront production URL:**
  <https://newshub-web-two.vercel.app> (verified 2026-12-14). The API
  base and image remote patterns derive from `NEXT_PUBLIC_API_URL`
  (build-time), so production must set it explicitly. The canonical
  site URL comes from `NEXT_PUBLIC_SITE_URL`; the in-code fallback is
  the legacy `https://pre-advanced-websites-news-next.vercel.app`, so
  a production build without the variable would emit wrong canonical
  URLs. The panel value itself is not in this repo; its *effect* was
  verified by read-only checks (canonical/Open Graph/sitemap/robots
  on the production domain, 2026-12-14).
- **Dashboard production URL:**
  <https://newshub-dashboard-blue.vercel.app> (verified 2026-12-14,
  login page). Production builds need `NEXT_PUBLIC_API_URL`; in proxy
  mode it is the same-origin `/api/v1` path and the server-only
  `API_PROXY_TARGET` runtime variable must point at the Render API
  origin (presence verified by behavior: the proxy forwards
  `/api/v1/health` successfully). Legacy-image previews additionally
  need the build-time `NEXT_PUBLIC_STOREFRONT_URL` set to the
  storefront production origin — corrected and redeployed
  (owner-confirmed 2026-12-15); unset, the build bakes in a
  `localhost:3000` fallback and legacy thumbnails break.
- Preview deployments, if any, cannot be verified from this
  repository — do not assume preview behaves like production.

## Environment Variables

Names and purpose only — **never commit real values**. "Consumed by"
was checked against the code on `main`.

### API (`apps/api`)

| Variable | Required | Consumed by | If missing/invalid |
|---|---|---|---|
| `DATABASE_URL` | yes | Prisma (`schema.prisma` `env("DATABASE_URL")`), seed target | API cannot connect at boot |
| `JWT_SECRET` | yes in production | `tokens.ts` (boot refuses missing/placeholder in production) | Boot fails in production; insecure dev fallback locally |
| `NODE_ENV` | yes (`production` in prod) | Cookie `Secure` flag, JWT secret guard, seed guard | Dev behaviours leak into production |
| `PORT` | platform-provided | `main.ts` listen (default `3001`) | Render injects it; never pin it manually in prod |
| `DASHBOARD_URL` | yes in prod (dev default `:3212`) | CORS allowlist (`main.ts`) | Cookie/CORS flows fail for the dashboard origin |
| `STOREFRONT_URL` | yes in prod (dev default `:3000`) | CORS allowlist (`main.ts`) | Storefront origin not allowed |
| `API_PUBLIC_URL` | yes for media URLs (default `http://localhost:3001`) | `cover-url.ts` | Media URLs point at localhost |
| `TRUST_PROXY` | when behind exactly one proxy | `main.ts` (`configureTrustProxy`, trusts 1 hop iff `=true`) | All clients share the proxy IP for throttling |
| `JWT_ACCESS_TTL_MIN` | no (15) | `tokens.ts` | Default 15 min applies |
| `REFRESH_TTL_DAYS` | no (7) | `tokens.ts` | Default 7 days applies |
| `THROTTLE_DEFAULT_LIMIT` | no (1000) | `app.module.ts` throttler | Default applies |
| `MEDIA_DIR` | no (`./storage`; Docker image `/data/media`) | `storage.service.ts` (local provider only) | Local FS storage under the default root |
| `STORAGE_PROVIDER` | yes in prod (`s3`); unset = local outside prod | `storage-config.ts` (boot-time fail-fast) | Boot refuses in production; never silently local |
| `S3_ENDPOINT` | yes with `s3` | `s3-storage.service.ts` (https; http loopback dev only; no userinfo) | Boot fails fast |
| `S3_BUCKET` | yes with `s3` | Object store (expected **private**) | Boot fails fast |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | yes with `s3` | SigV4 signing, backend-only | Boot fails fast; never sent to browsers |
| `S3_REGION` | no (`auto`) | SigV4 credential scope | Default applies |
| `S3_TIMEOUT_MS` | no (15000; 100–300000) | Object-store transport timeout | Boot fails fast if invalid |
| `TEST_DATABASE_URL` | tests only | API jest e2e setup | `npm run test:e2e` cannot run |
| `ALLOW_DESTRUCTIVE_SEED` | prod seed opt-in only | seed guard | Destructive seed refused in production |

`DATABASE_URL_UNPOOLED` is **not** read by the code on `main`
(including the merged Tigris implementation, PR #93); it exists only
on the unmerged `feat/render-free-deployment` changes and must not be
relied on. The `STORAGE_PROVIDER`/`S3_*` names above are read by the
merged `main` code and are required in production (fail-fast).

### Storefront (`apps/storefront`)

| Variable | Required | Notes |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | required in prod | Build-time; includes `/api/v1`. Unset locally → static-data fallback |
| `NEXT_PUBLIC_SITE_URL` | required in prod | Build-time canonical/OG origin; in-code fallback is a legacy Vercel URL (see above) |
| `API_INTERNAL_URL` | optional (server-side) | Server fetch base override (`src/lib/api.ts`, Docker local mode) |
| `NEXT_DOCKER_LOCAL_IMAGE_MODE` | Docker builds only | Enables same-origin API/media routing in the local Docker image; never in production builds (ADR-018) |

### Dashboard (`apps/dashboard`)

| Variable | Required | Notes |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | required in prod | Build-time; absolute API base locally, `/api/v1` (same-origin) in proxy-mode production |
| `NEXT_PUBLIC_STOREFRONT_URL` | required in prod builds that show legacy images | **Build-time** origin prepended to legacy `/images/...` URLs (`media-url.ts`). Production value: `https://newshub-web-two.vercel.app` (corrected + redeployed, owner-confirmed 2026-12-15). Unset at build → baked-in `http://localhost:3000` fallback breaks legacy previews |
| `API_PROXY_TARGET` | required in proxy mode (server-only runtime) | `proxy.server.ts` `resolveProxyTarget`; missing/invalid → proxy returns `503`. Never prefix with `NEXT_PUBLIC_` |

### E2E / CI

`E2E_DATABASE_URL`, `E2E_*_EMAIL`/`E2E_*_PASSWORD`, `E2E_JWT_SECRET`
(required, no fallback), optional `E2E_API_URL` — CI job env and local
gitignored files only. `API_PROXY_TARGET` (required by dashboard
code in proxy mode) is documented in `apps/dashboard/.env.example`.

Secret values live only in gitignored local files, CI job env, or
hosting-panel settings. **Never commit real secrets.** See
`docs/security.md` for the security side of secrets handling.

## Database

- Schema: `apps/api/prisma/schema.prisma`; migrations:
  `apps/api/prisma/migrations/` (15 migration directories on `main`).
- Deploy path: `prisma migrate deploy` (forward-only; Prisma generates
  no down-migrations — rollback is manual SQL / forward-fix, and no
  per-migration rollback procedure is documented). This is a manual
  operator step against the target database (e.g. Neon production,
  `NOT VERIFIED` connection-string form). Run it **before** deploying
  API code that depends on the new schema.
- Seed: `prisma:seed` (`tsx prisma/seed.ts`) truncates editorial
  tables; blocked in production without `ALLOW_DESTRUCTIVE_SEED=true`.
- Test databases: `newshub_test` (API jest e2e), `newshub_e2e`
  (Playwright; name asserted in `global-setup.ts`).
- Production migrations: no automation exists. The supported procedure
  is the manual `migrate deploy` above; whether/when it was last run
  against Neon production is `NOT VERIFIED`.

## Build and Start

- Development: `tsx watch` (API) / `next dev` (frontends, storefront
  with `build:locales` pre-step).
- Build: `tsc -p tsconfig.build.json` (API) / `next build`
  (frontends).
- Production start: `node dist/main.js` (API, Docker `CMD` on Render;
  local Compose sets `PORT=3001`) / `next start` (frontends; dashboard
  `:3002` locally, platform-assigned port on Vercel).
- CI builds all three JS apps on every PR/push to `main`.

## Health and Readiness

The API exposes (prefix `/api/v1`, throttling skipped):

- `GET /health` — liveness, process alive, no dependencies. This is
  the path declared in the prepared `render.yaml` Blueprint.
- `GET /health/ready` — readiness, `SELECT 1` against PostgreSQL;
  `503 Database unreachable` when the database is down
  (`apps/api/src/health/health.controller.ts`).

Frontends expose no health/readiness endpoints of their own.

## Post-deploy checks

After any production deploy (manual — CI does not deploy):

1. `GET https://newshub-mc3o.onrender.com/api/v1/health` → `{"status":"ok",…}`
   (allow for free-plan cold start).
2. `GET https://newshub-mc3o.onrender.com/api/v1/health/ready` →
   `{"status":"ready",…}` (proves the API can reach Neon).
3. Storefront: open <https://newshub-web-two.vercel.app> (and `/en`) —
   published articles/opinions render, no error boundary.
4. Dashboard: open
   <https://newshub-dashboard-blue.vercel.app/login> and sign in with
   an editorial account; protected modules load (exercises the
   same-origin proxy + cookie flow end to end).
5. If media uploads changed: upload/attach a cover in the dashboard
   and confirm it renders on the storefront (see the media
   persistence warning above).

## Preview

Preview behaviour (triggers, env wiring, API connectivity) is
`NOT VERIFIED` from this repository. Do not assume preview behaves
like production.

## Rollback

| Layer | Status |
|---|---|
| Application (Vercel/Render panels) | `NOT VERIFIED` in-repo — platform-level returns live in the panels, outside this repo |
| Git revert | MANUAL (available via history; no documented procedure) |
| Database migrations | MANUAL, PARTIAL (forward-only `migrate deploy`; per-migration notes only in `data-model-physical-plan.md`; no tested down path) |
| Configuration | MANUAL (panel env settings / CI job env; no versioned promotion) |

Rollback as a whole: **Known limitation** — no documented automated
rollback exists.

## Backups

Backups are **manual only**. Follow `docs/runbooks/backup-restore.md`:
`npm run backup` (+ `backup:drill` verification) for the native setup,
or the Docker-section `pg_dump` procedure, which is mandatory before
any migration against real data. There is no scheduled/offsite backup
and **no point-in-time recovery is promised**; any Neon-native backup
capability for the production project is `NOT VERIFIED` in this phase.
A manual dump is not an automated backup strategy — copy dumps off the
host/panel manually.

## Known Limitations

- No dedicated staging environment.
- No documented automated rollback (app, database, or config).
- Hosting-panel configuration (Render service settings, Vercel
  projects/env, Neon project/branch settings) is defined outside this
  repository and marked `NOT VERIFIED` above; production cannot be
  reproduced from `main` alone until an operator records/applies it.
- `render.yaml` is prepared but **not applied/synced** (production
  variables were set in the panel directly, owner-confirmed
  2026-12-15). The `DATABASE_URL_UNPOOLED`/`directUrl` split exists
  only on unmerged branch `feat/render-free-deployment`; the adapted
  S3/Tigris storage (private bucket + proxy delivery) is merged on
  `main` via PR #93.
- Media durability: new uploads persist in Tigris (`newshub-media-prod`,
  configured per owner confirmation; development smoke test passed
  2026-12-15). Legacy `/images/...` assets intentionally stay in the
  Storefront repo (no migration); the public content route remains
  capability-by-UUID (see [Media storage](#media-storage-tigris)).
- Free-plan cold starts: Render Free spin-down means the first request
  after idle can take ~1 min (dashboard proxy timeout is sized for
  this).
- No scheduled/offsite backups; no PITR promised (manual runbook only).
- CI and local PostgreSQL ports differ (`5432` vs `5433`); this
  document tabulates them.
- Frontends have no health/readiness endpoints (Docker healthchecks
  probe `/es` and `/login` instead).
- `DASHBOARD_URL` default targets the E2E origin; local dev must
  override it (fragile if forgotten).
- Panel-internal details that remain `NOT VERIFIED` from this repo:
  Render service name/plan/region/deploy trigger and Neon
  connection-string form (see the evidence labels at the top).

## Source References

- `apps/api/package.json`, `apps/storefront/package.json`,
  `apps/dashboard/package.json`, `apps/e2e/package.json`
- `apps/api/.env.example`, `apps/storefront/.env.example`,
  `apps/dashboard/.env.example`, `apps/e2e/.env.example`
- `.github/workflows/ci.yml`
- `apps/api/src/main.ts`, `apps/api/src/app.module.ts`,
  `apps/api/src/health/health.controller.ts`,
  `apps/api/prisma/schema.prisma`
- `apps/dashboard/shared/api/proxy.server.ts`,
  `apps/dashboard/app/api/v1/[...path]/route.ts`
- `apps/storefront/next.config.ts`,
  `apps/storefront/src/shared/config/site.ts`
- `render.yaml` (prepared, not applied) and branch
  `feat/render-free-deployment` commit `94b091b` (original Blueprint)
- `compose.yaml`, `.env.docker.example`, `apps/api/Dockerfile`,
  `apps/storefront/Dockerfile`, `apps/dashboard/Dockerfile`,
  `docs/adr/ADR-018-docker-topology.md`,
  `docs/docker/phase-2-plan.md`
- `apps/e2e/playwright.config.ts`, `apps/e2e/global-setup.ts`,
  `apps/e2e/scripts/pretest.cjs`
- `docs/getting-started.md`,
  `docs/source-of-truth.md`,
  `docs/runbooks/backup-restore.md`

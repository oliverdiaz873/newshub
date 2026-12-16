# Newshub

Newshub is a bilingual (Spanish / English) digital news platform with a
public reading site, an editorial back-office, and a REST API backed by
PostgreSQL. It is an academic and portfolio project that is deployed in
production.

## Applications

Newshub is a monorepo with four independent apps. There is no root
`package.json` and no npm workspaces: each app installs and runs from its
own directory (`apps/<name>/`).

| App | Path | Description | Audience |
|---|---|---|---|
| API | `apps/api` | NestJS + Prisma + PostgreSQL editorial API (REST, `/api/v1`) | System — consumed by both frontends |
| Dashboard | `apps/dashboard` | Next.js editorial back-office (articles, opinions, categories, authors, media, planning, scheduling, history, audit) | **Private** — authenticated editorial staff only |
| Storefront | `apps/storefront` | Next.js public news site (home, categories, article/opinion detail, search, legal pages, sitemap/robots) | **Public** — unauthenticated readers |
| E2E harness | `apps/e2e` | Playwright test harness (isolated database, ports `3210`–`3212`) | Development/CI only — not a deployed product |

Browser traffic never touches the database directly. The API is the sole
application-facing source of truth (see
[`docs/architecture.md`](docs/architecture.md)):

```text
PostgreSQL
  ↓
NestJS API (/api/v1)
  ↓
Storefront (public, reads published content)
Dashboard (editorial, authenticated writes)
```

## Production URLs

| Service | URL | Hosting (not configured in this repo — see below) |
|---|---|---|
| API | <https://newshub-mc3o.onrender.com> | Render |
| Dashboard (editorial, authenticated) | <https://newshub-dashboard-blue.vercel.app> | Vercel |
| Storefront (public) | <https://newshub-web-two.vercel.app> | Vercel |

These URLs responded to read-only checks on 2026-12-14 (`GET
/api/v1/health` and `/api/v1/health/ready` on the API, the storefront
home in Spanish, and the dashboard login page). Hosting-provider panel
settings, environment values, and database-project details are **not**
in this repository; items that could not be verified from the code in
this phase are marked `NOT VERIFIED` in
[`docs/deployment.md`](docs/deployment.md). A prepared-but-not-applied
Render Blueprint for the API is documented there and in `render.yaml`.

## Production architecture

![Newshub production deployment architecture diagram](docs/architecture/deployment-architecture.svg)

Production topology: Vercel hosts both Next.js frontends (public
Storefront and editorial Dashboard), Render hosts the NestJS API
(Docker), Neon holds PostgreSQL, and Tigris provides private
S3-compatible media storage read through the API proxy. Legacy
`/images/...` assets remain Storefront static files by design; new
editorial uploads persist in Tigris. See
[`docs/architecture.md`](docs/architecture.md) and
[`docs/deployment.md`](docs/deployment.md#media-storage-tigris) for
the detailed flows.

## Tech stack

Versions below are taken from each app's committed `package.json` on
`main`; each app is the authority for its own dependencies.

- **API** (`apps/api`): NestJS 11, Prisma 6, PostgreSQL, JWT access
  tokens + rotating HttpOnly refresh cookies, helmet, throttling.
- **Storefront & Dashboard**: Next.js 16 (App Router), React 19,
  TypeScript, `next-intl`. The storefront additionally uses Tailwind CSS.
- **E2E** (`apps/e2e`): Playwright against an isolated test database.
- **Local containers (optional)**: `compose.yaml` Docker topology
  (ADR-018) for a full local stack.

## Authentication and media storage

Editorial endpoints require JWT access tokens (15 min) with rotating
HttpOnly refresh cookies and role checks (`admin`, `editor`,
`reviewer`); public reading endpoints are unauthenticated. The
dashboard keeps the access token in `sessionStorage` and reaches the
API through its same-origin `/api/v1` proxy in production, keeping
the refresh cookie first-party (see
[`docs/security.md`](docs/security.md)).

Uploaded media persists in a **private Tigris bucket** in production
(`STORAGE_PROVIDER=s3`; SigV4 signed server-side, no extra SDK) and
is read back through the API's `GET /api/v1/media/:id/content` proxy
route. Local development/E2E use the filesystem provider instead,
and legacy seeded images (`/images/...`) remain Storefront static
assets by design — see
[`docs/deployment.md`](docs/deployment.md#media-storage-tigris).

## Local development

Prerequisites: Node.js 24 (CI uses Node 24), npm, and PostgreSQL 17+.
The native local setup uses a PostgreSQL instance on port `5433` with
three databases (`newshub_dev`, `newshub_test`, `newshub_e2e`); see
[`docs/getting-started.md`](docs/getting-started.md) for the full
walkthrough, including the optional Docker stack.

Install each app from its own directory, then copy each `.env.example`
to its local (gitignored) env file and adjust hosts/ports. Never commit
real env files or secrets.

```bash
cd apps/api && npm install
cd ../storefront && npm install
cd ../dashboard && npm install
cd ../e2e && npm install          # only needed for the E2E harness
```

Database (API directory):

```bash
cd apps/api
npx prisma migrate deploy
npx prisma generate
npm run prisma:seed               # optional dev fixtures; blocked in production without ALLOW_DESTRUCTIVE_SEED=true
```

Run each app in its own terminal:

```bash
cd apps/api       && npm run dev  # API on :3001 (tsx watch)
cd apps/storefront && npm run dev # public site on :3000 (runs build:locales first)
cd apps/dashboard  && npm run dev # editorial back-office on :3002
```

Key environment variables (names only — see the per-app `.env.example`
files and [`docs/deployment.md`](docs/deployment.md) for details):
`DATABASE_URL`, `JWT_SECRET`, `DASHBOARD_URL`, `STOREFRONT_URL`,
`API_PUBLIC_URL`, and for media storage `STORAGE_PROVIDER=s3` with
`S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
for the private Tigris object store that persists editorial uploads
in production (API); `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL`
(storefront); `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_STOREFRONT_URL`,
and server-only `API_PROXY_TARGET` for the dashboard same-origin API
proxy.

Quality gates per app (run from the app directory): `npm run lint`,
`npm run type-check`, `npm run build`; the API additionally has
`npm test` and `npm run test:e2e`. CI (`.github/workflows/ci.yml`) runs
four independent jobs (`api`, `storefront`, `dashboard`, `e2e`) on pull
requests to `main` and on pushes to `main`. There is no deploy job in
CI, and no Prettier step in CI.

## Internationalization

The storefront supports Spanish (`es`, default) and English (`en`) via
`next-intl`: static UI translations live in
`apps/storefront/src/i18n/locales/{locale}/*.json` and are compiled by
`build:locales` (runs before `dev`/`build`) into
`apps/storefront/messages/{locale}.json`. Content translations
(articles, opinions, categories, authors) are data, served by the API
from the `locales` table. Dashboard UI strings likewise ship in Spanish
and English message files.

## Documentation

Start with [`docs/getting-started.md`](docs/getting-started.md).
Canonical references:

- [Architecture](docs/architecture.md) — how the system fits together
- [Deployment](docs/deployment.md) — environments, production topology,
  env-var inventory, health checks, rollback limits
- [Security](docs/security.md) — implemented security controls and limits
- [Folder structure](docs/folder-structure.md)
- [Source of truth](docs/source-of-truth.md) — authority order when
  documents and code disagree (implementation first)
- [Features](docs/features/README.md) — feature specifications
- [ADRs](docs/adr/README.md) — architectural decisions
  (`Accepted`/`Proposed`/`Rejected` status per ADR)
- [Technical debt](docs/technical-debt.md)
- [Backup & restore runbook](docs/runbooks/backup-restore.md)

## Versioning

GitHub tags and releases follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
(`vMAJOR.MINOR.PATCH`). Notable changes are recorded in
[CHANGELOG.md](CHANGELOG.md).

## License

MIT — see [LICENSE](LICENSE).

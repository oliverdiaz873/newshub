# Architecture

## Overview

Newshub is a monorepo with four apps that evolve independently:

```text
apps/api         NestJS + PostgreSQL + Prisma — editorial API (REST /api/v1)
apps/dashboard   Next.js — editorial back-office (feature-based)
apps/storefront  Next.js 16 App Router — bilingual public news site
apps/e2e         Playwright — centralized E2E harness (isolated database)
```

Data direction (ADR-012, status `Proposed` — implemented in substance,
formal gates G0–G4 and `src/data` deletion F6 still pending):

```text
PostgreSQL (persistence source of truth)
  ↓
Prisma (mirrors the physical model)
  ↓
NestJS API (/api/v1, sole application-facing source of truth)
  ↓
Storefront / Dashboard (API clients, never direct DB access)
```

Each app installs and runs on its own (`apps/<name>/package.json`; no root
`package.json`, no workspaces). Ports — dev vs E2E differ intentionally:

| Service | Development | E2E harness |
|---|---|---|
| API | `:3001` | `:3211` |
| Dashboard | `:3002` | `:3212` |
| Storefront | `:3000` | `:3210` |

Canonical detail lives in specialized docs (linked per section, not
duplicated here): API/data → `apps/api/docs/`; dashboard →
`docs/dashboard/`; E2E/coverage/MCP → `apps/e2e/docs/`; decisions → `docs/adr/`.

## Production topology

![Newshub production deployment architecture diagram](architecture/deployment-architecture.svg)

Each app deploys independently (full detail, evidence labels, and
`NOT VERIFIED` panel items in `docs/deployment.md`):

| Service | Hosting | URL (verified by read-only check 2026-12-14) |
|---|---|---|
| API | Render (Docker image from `apps/api/Dockerfile`) | <https://newshub-mc3o.onrender.com> |
| Dashboard (Next.js) | Vercel | <https://newshub-dashboard-blue.vercel.app> |
| Storefront (Next.js) | Vercel | <https://newshub-web-two.vercel.app> |
| PostgreSQL | Neon | connection string via secret env (`NOT VERIFIED` from this repo) |

```text
Readers ──▶ Storefront (Vercel) ──▶ API (Render) ──▶ Neon PostgreSQL
Editors ──▶ Dashboard (Vercel) ──▶ Dashboard /api/v1 proxy ──▶ API (Render)
```

- **Storefront → API:** fetches `NEXT_PUBLIC_API_URL` (build-time,
  includes `/api/v1`) server- and client-side; never the database.
- **Dashboard → API:** same-origin proxy in production. The browser
  calls the dashboard's own `/api/v1/...`
  (`NEXT_PUBLIC_API_URL=/api/v1`); the Next.js route handler
  (`app/api/v1/[...path]/route.ts`) forwards server-side to the API
  origin in the server-only `API_PROXY_TARGET` variable, keeping the
  refresh cookie first-party (`SameSite=Lax`). Access tokens stay in
  `sessionStorage` tab-scoped (ADR-011); the API remains the
  authoritative auth enforcer.
- **API → database:** Prisma over `DATABASE_URL` is the only database
  path. On `main` there is no pooled/unpooled split in code (the
  `DATABASE_URL_UNPOOLED`/`directUrl` variant — unrelated to storage —
  exists only on unmerged branch `feat/render-free-deployment`; the
  Tigris S3 storage was implemented separately and merged in PR #93).
- **Infra as code:** no Vercel config is committed; repo-root
  `render.yaml` is a prepared-but-not-applied Render Blueprint adapted
  to the shipped code — do not sync it without checking the panel
  first (see `docs/deployment.md`).

## API (`apps/api`)

NestJS modular monolith organized by features (`src/modules/`: articles,
opinions, categories, authors, editorial, media, planning, scheduling,
notifications, history, syndication, auth), plus `PrismaModule`, health,
scheduling and throttling. Global prefix `api/v1`, helmet, CORS restricted
to dashboard/storefront origins, `ValidationPipe`, JWT access (15 min) +
httpOnly refresh rotation with reuse detection, role guards
(`admin, editor, reviewer`).

Layering per feature: **Controller → Service → Repository → PostgreSQL**
via `PrismaService`. Repositories own all Prisma access; the frontend never
touches the database (`scripts/ssot-guard.mjs` enforces the boundary).

## Dashboard (`apps/dashboard`)

Next.js back-office with `app/` (thin routing + composition), `features/`
(domain modules incl. transversal `editorial-shared`: history panel,
locale tabs, scheduling, validators) and `shared/` (UI only, no domain).
Dependency direction `app → features → shared` (`shared → features`
forbidden). Rulebook: `docs/dashboard/feature-architecture.md`.
Dev on `:3002` (E2E serves it on `:3212`).

## Storefront (`apps/storefront`)

Next.js `16` App Router bilingual (015, `es` default via `next-intl`) public
site, **API-first**: pages fetch `NEXT_PUBLIC_API_URL` (already includes
`/api/v1`; `next.revalidate: 60`); `src/data/` holds only TypeScript types under
ADR-012 quarantine (boundary enforced, deletion gate F6 pending). When the
variable is unset, the storefront renders from the local static data layer
(development fallback); fetch failures otherwise reach the error boundary.
Detail routes keep `notFound()` semantics; `next/image` uses remote patterns
derived from the API URL.

Routes under `app/[locale]/`: home, 7 fixed + 1 dynamic category pages,
news detail (`news/[category]/[slug]`), opinion detail (`opiniones/[slug]`),
search, legal (privacy/terms), plus `sitemap.ts`/`robots.ts`.

i18n pipeline (unchanged, still local): static `src/i18n/locales/{locale}/*.json`
+ `scripts/build-locales.ts` (runs before `dev`/`build`) → `messages/{locale}.json`
consumed by `next-intl` (`routing.ts`, `request.ts`, `proxy.ts` middleware).

Layout/theming: root layout (html, fonts, theme script) + locale layout
(locale validation, `NextIntlClientProvider`, Header/Footer, ScrollToTop);
custom theme system (`light/dark/system`) in `src/theme/`; Server Components
by default with client islands (theme, nav, search); Tailwind + co-located CSS.

## E2E (`apps/e2e`)

Centralized Playwright harness: `playwright.config.ts` spins API `:3211` +
dashboard `:3212` + storefront `:3210` against an isolated `newshub_e2e`
database (name asserted in `global-setup.ts`, migrate + deterministic seed).
`pretest.cjs` cleans build output, e2e storage and ports. Specs mix UI flows
with direct-API setup/cleanup; role sessions avoid the login rate limit.
Coverage matrix and residual risks: `apps/e2e/docs/coverage.md`.

Playwright MCP exists solely as exploration/debugging infrastructure
(minimal `mcp.config.json`, read-only prompts, never in CI — see
`apps/e2e/docs/mcp/README.md`).

## Database

PostgreSQL is the persistence source of truth; Prisma mirrors it
(`prisma migrate deploy`, `prisma generate`, `tsx prisma/seed.ts`;
 15 migrations applied). Documented end to end in `apps/api/docs/`:
business rules (BR-001…BR-023), conceptual/logical/physical models,
retention policy (BR-023: terminal webhook deliveries 30 days, actives
never). Locales are data (`locales` table); content translations are weak
entities; history (`revisions`/`audit_events`) is append-only and survives
content deletion by design.

Media bytes are NOT in PostgreSQL: `media_assets.storage_key` holds an
opaque key resolved by the storage provider — local filesystem
(`MEDIA_DIR`) in development/E2E, or an S3-compatible private bucket
(Tigris, `STORAGE_PROVIDER=s3`) in production, served back through the
API's `/api/v1/media/:id/content` proxy route. Legacy seeded keys
(`/images/...`) remain storefront-served static paths. See the media
storage section of `docs/deployment.md`.

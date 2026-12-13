# Docker Phase 2 Plan — Storefront + Dashboard

Status: Implemented on `feat/docker-phase-1` (uncommitted, pending review;
see §14 "Implementation as built" for decisions, spike evidence and limits)
Originally: Proposed (planning only)
Date: 2026-12-12
Predecessor: `docs/adr/ADR-018-docker-topology.md` (Phase 1, commits on
`feat/docker-phase-1`), audit findings M-1 (fixed), M-3 (spike evidence —
closed by the reproducible protocol in §9 of this plan).

Legend used throughout: **Confirmed** = verified in current code/evidence ·
**Proposed** = recommended design, not yet implemented · **Pending approval**
= needs Oliver's explicit decision before implementation.

## 1. Objective and scope

Dockerize Storefront (`apps/storefront`) and Dashboard (`apps/dashboard`)
and integrate both with the Phase 1 stack (PostgreSQL + API + one-shot
`migrate`), so the full product can run in containers while the native
host flow remains untouched and primary for daily development.

In scope for Phase 2: two frontend images, Compose services on the
existing `edge` network, the build/runtime environment split, an
controlled media-population procedure, healthchecks and smoke/E2E-impact
validation.

Out of scope: reverse proxy/TLS, production domains, image publishing,
CI changes, E2E runner containerization, any database migration of
existing content (see §7 decision P-5), Kubernetes or new services.

## 2. Architecture proposed

```text
                    HOST (browser)
        ┌──────────────┬────────────────┬──────────────┐
        │ storefront   │ dashboard      │ api          │   edge (published)
        │ :3000→3000   │ :3002→3002     │ :3001→3001   │
        └──────┬───────┴───────┬────────┴──────┬───────┘
               │ SSR (storefront only, server-only base)
               │───────────────► api:3001 ◄────┘ browser fetch (baked public URL)
        backend: api ⇄ postgres:5432 · media volume newshub_media:/data/media (api only)
```

**Confirmed facts driving the design:**

- Neither frontend has a root `package.json` dependency on the API at
  build time: the storefront build succeeds with no API reachable (CI
  proves it; `src/lib/api.ts:90-93` returns `null` → local static
  fallback), and the dashboard makes **no server-side API fetch at all**
  (its only fetch layer is the `'use client'` module
  `apps/dashboard/shared/api/auth.tsx`; every `fetch(` in the app lives
  there — grep-verified).
- Storefront server fetch sites: locale pages via
  `apiGetNoStoreOutcome` (`news/[category]/[slug]/page.tsx`,
  `opiniones/[slug]/page.tsx`, `category/[slug]/page.tsx`), navigation
  categories (`features/navigation/services/nav-categories.ts:46`), and
  the shared `news-content` service — which is *also* called from the
  client hook `useSearch.ts:22,41`. One helper, `getApiBase()`
  (`src/lib/api.ts:90-93`), serves both contexts today.
- Dashboard media previews resolve absolute URLs as-is
  (`features/media/lib/media-url.ts:8-10`), so the browser fetches
  `API_PUBLIC_URL` origins directly there; the storefront `next/image`
  optimizer fetches the same absolute cover URLs **server-side** inside
  its container (`next.config.ts:15-25` derives the remote pattern from
  `NEXT_PUBLIC_API_URL`).
- `NEXT_PUBLIC_*` values are inlined at build time in client **and**
  server chunks (installed Next 16.4.6 docs
  `environment-variables.md:164`; Phase 1 spike grep over a temp build).
- Storefront build runs `build:locales` first (`package.json:8`):
  `tsx scripts/build-locales.ts` merges `src/i18n/locales/{locale}/*.json`
  into `messages/{locale}.json` (`build-locales.ts:20-49`). `tsx` is a
  devDependency, so the builder stage must keep devDeps; `messages/` is
  build output and must be regenerated in-image, never copied from host.
- Dashboard build is plain `next build` (`package.json:9`); its messages
  are static JSON under `src/messages/`. No pre-step. **Confirmed.**
- Both lockfiles already contain `sharp@0.35.6` (transitive via Next —
  `package-lock.json` `node_modules/sharp`), so image optimization needs
  **no new dependency**; the installed self-hosting docs note a glibc
  memory-allocator caveat for sharp (`self-hosting.md:25`) to verify.
- Next 16 still supports `output: 'standalone'`: it emits
  `.next/standalone` with a minimal `server.js`, and `public/` plus
  `.next/static` must be copied into it explicitly
  (`next/dist/docs/.../output.md:35-54`).

## 3. Files to create or modify (Phase 2 implementation)

| Action | Path | Notes |
|---|---|---|
| Create | `apps/storefront/Dockerfile`, `.dockerignore` | Multi-stage; contexts per app (ADR-018 rationale) |
| Create | `apps/dashboard/Dockerfile`, `.dockerignore` | Same pattern |
| Modify | `apps/storefront/next.config.ts` | `output: 'standalone'` (P-2); possibly optimizer strategy (P-3) |
| Modify | `apps/dashboard/next.config.ts` | `output: 'standalone'` (P-2) |
| Modify | `apps/storefront/src/lib/api.ts` | Server-only internal base in `getApiBase()` (P-1) |
| Modify | `compose.yaml` | Two services on `edge`; build args; healthchecks |
| Modify | `.env.docker.example` | Frontend host ports + `NEXT_PUBLIC_SITE_URL` |
| Modify | `docs/deployment.md`, `docs/getting-started.md`, `docs/docker/phase-2-plan.md` (status), ADR-018 (addendum) | Same-scope docs rule |

Explicitly **not** modified: dashboard data-fetching code (browser-only,
no internal base needed), Playwright harness (Phase 2 keeps host E2E, §10),
CI workflows.

## 4. Code changes required and justification

### 4.1 Storefront `getApiBase()` server/browser split — **Proposed (P-1)**

Minimal change, single function (`src/lib/api.ts:90-93`):

```ts
export function getApiBase(): string | null {
  const isServer = typeof window === 'undefined';
  const base = (isServer ? process.env.API_INTERNAL_URL : undefined)
    ?? process.env.NEXT_PUBLIC_API_URL;
  const trimmed = base?.trim();
  return trimmed ? trimmed.replace(/\/+$/, '') : null;
}
```

Justification: `API_INTERNAL_URL` has no `NEXT_PUBLIC_` prefix, so Next
does **not** inline it; the server bundle reads it at runtime, letting one
image serve SSR via `http://api:3001/api/v1` (Compose DNS, spike-proven)
and browser search via the baked public URL. On the host (native dev)
`API_INTERNAL_URL` is unset and behavior is byte-identical to today.
`useSearch` (client) keeps the public path; SSR pages get the internal
one; `news-content` works in both because the branch is evaluated per
execution context, not per import.

Rejected alternative: baking `http://api:3001/...` into
`NEXT_PUBLIC_API_URL` (breaks all browser fetches — spike-proven).

### 4.2 `output: 'standalone'` in both `next.config.ts` — **Proposed (P-2)**

Required for minimal runtime images (`server.js` + traced files instead
of full `node_modules`). Risks to verify in the Phase 2 spike: (a) local
`next build` output changes (dev unaffected — `next dev` ignores it);
(b) Vercel deployment compatibility, since no Vercel config exists in
repo to confirm against (`docs/deployment.md:83-96`); (c) `public/` and
`.next/static` copies and `HOSTNAME=0.0.0.0`/`PORT` runtime env, without
which the standalone server binds localhost inside the container.

### 4.3 Image-optimizer/media origin strategy — **Pending (P-3, spike-decided)**

The one genuinely open technical question. Facts: API cover URLs are
absolute, built from `API_PUBLIC_URL` (`cover-url.ts:13`); dashboard
previews fetch them from the browser as-is; the storefront optimizer
fetches them from inside its container; production Next blocks local IPs
in the optimizer (`next.config.ts:39` is dev-only).

| Option | Mechanism | Trade-off |
|---|---|---|
| A (first try) | `API_PUBLIC_URL=http://host.docker.internal:<apiPort>` **only as seen by the storefront container** is impossible (single API env) — variant: keep browser URL `localhost:<port>` and add `extra_hosts: host.docker.internal:host-gateway` + set API_PUBLIC_URL to the Docker Desktop hostname; test whether host browsers resolve it | One env to rule both; depends on Docker Desktop name resolution from host browsers (unverified) |
| B | Same-origin rewrites: `NEXT_PUBLIC_API_URL` = the frontend's own published origin + `rewrites()` proxying `/api/v1/*` to `http://api:3001` in both apps; `API_PUBLIC_URL` = storefront origin | Eliminates the split entirely; bigger `next.config` change; an extra hop; cookies/CORS path changes need care |
| C | `images.unoptimized: true` in the Docker build only | Browser fetches covers directly (works with today's URLs); loses optimization/CLS benefits locally — acceptable dev-only fallback, not for prod parity |

Decision procedure: implement A behind the spike protocol in §9; if the
optimizer or dashboard previews fail, fall back to B. C only as
temporary dev relief. Production (public `API_PUBLIC_URL`) is unaffected
by all three.

## 5. Environment variables — build-time vs runtime

| Variable | When | Storefront | Dashboard | Notes |
|---|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | **Build-arg** (inlined) | browser + SSR fallback | browser (only path) | Per-environment image; value `http://localhost:${API_HOST_PORT}/api/v1` locally |
| `NEXT_PUBLIC_STOREFRONT_URL` | **Build-arg** | — | legacy `/images/` resolution (`media-url.ts:15`) | `http://localhost:${STOREFRONT_HOST_PORT}` |
| `NEXT_PUBLIC_SITE_URL` | **Build-arg** | canonical/OG URL (`site.ts:4-5`, default is the Vercel URL!) | — | Must be set explicitly in Docker builds or metadata points at `*.vercel.app` |
| `API_INTERNAL_URL` | Runtime, server-only | SSR base (§4.1) | — (not needed) | `http://api:3001/api/v1` in Compose |
| `PORT` / `HOSTNAME` | Runtime | `3000` / `0.0.0.0` | `3002` / `0.0.0.0` | Standalone `server.js` env contract |
| `NODE_ENV` | Runtime `production` | makes `dangerouslyAllowLocalIP` false (`next.config.ts:39`) | — | Interacts with P-3 |
| `API_PUBLIC_URL` (api svc) | Runtime (existing) | feeds cover URLs + optimizer | feeds dashboard previews | M-1 derivation already in place |

Compose build-arg pattern mirrors M-1 (host override names are
symmetric per frontend; the in-app variable keeps its `NEXT_PUBLIC_` name):
`NEXT_PUBLIC_API_URL: ${NEXT_PUBLIC_API_URL_STOREFRONT:-http://localhost:${STOREFRONT_HOST_PORT:-3000}/api/v1}`
for the storefront and `NEXT_PUBLIC_API_URL_DASHBOARD` for the dashboard.

## 6. Compose topology (proposed)

- Services `storefront` (`newshub/storefront:local`, target runtime) and
  `dashboard` (`newshub/dashboard:local`) on `edge` only; internal ports
  3000/3002; published loopback `127.0.0.1:${STOREFRONT_HOST_PORT:-3000}:3000`
  and `127.0.0.1:${DASHBOARD_HOST_PORT:-3002}:3002`; `init: true`,
  `cap_drop: [ALL]`, `no-new-privileges`, log caps — same hardening as API.
- No `depends_on` the API (audit M-1 correction): the storefront
  degrades gracefully without it and the dashboard shell/login render
  without it; only authenticated data calls need the API (browser-side).
- Healthchecks without new endpoints: `node -e fetch(...)` against `/`
  accepting 200/307 (storefront root locale-redirects via `proxy.ts`;
  dashboard root renders the app shell) — exact expected status pinned
  during implementation spike; a dedicated `/health` route is **not**
  proposed (extra code surface for a container nicety).
- Graceful shutdown: standalone `server.js` + tini (`init: true`) as with
  the API; verify `docker compose stop` completes without SIGKILL wait.
- The API's `DASHBOARD_URL`/`STOREFRONT_URL` CORS defaults already match
  the published origins; with host-port overrides they must follow
  (same coupling class as M-1 — document in `.env.docker.example`).

## 7. Media migration procedure (controlled, not executed in planning)

**Baseline (measured read-only during this planning, origin =
`C:\Users\dell\Desktop\newshub\apps\api\storage`, 4 files). Destination
`newshub_media` verified empty, owned `node:node`.**

| SHA256 | File | Bytes |
|---|---|---|
| `CF79BCB8…C1A4` | `00/002151e4-1556-4434-9070-88919622e644.jpg` | 86169 |
| `A0EF140F…629308` | `26/26a7ae4d-9aa3-4528-a7a3-bad5e40011fc.png` | 257576 |
| `2F833EBD…810` | `54/54c68b43-6260-4a8f-9dbf-af4776f15814.jpg` | 68851 |
| `352874E6…103` | `e4/e458e898-e9ee-4381-8c8d-6a38b3e437bd.webp` | 12782 |

Procedure for the implementation phase (originals never deleted/moved):

1. Re-hash origin; abort if it differs from this baseline (drift = stop).
2. Copy with a throwaway container mounting origin read-only and the
   volume read-write (`cp -rn` no-clobber semantics), as `node` user.
3. Re-hash destination in-place; require exact SHA256+path equality for
   all 4 files and a final count of exactly 4 (no duplicates/extras).
4. Verify ownership `node:node` on the tree (`ls -lR`).
5. Read test: with the stack up, `GET /api/v1/media/:id/content` only
   becomes meaningful if matching DB rows exist — see P-5. Independent of
   that decision, prove byte-reads inside the API container as `node`.

**P-5 (Pending approval):** files without DB rows are invisible orphans.
Choose explicitly: (a) also restore a `pg_dump` of the native dev DB into
Docker (approved data operation, separate step), (b) files-only as
continuity for future uploads, or (c) start media empty. Recommendation:
(a) only if Oliver wants his current editorial content in Docker;
otherwise (c) — simplest, honest, no orphan confusion.

## 8. Test plan (Phase 2 implementation)

1. `docker compose config -q` + rendered-env assertions for both
   port scenarios (M-1 pattern) for every new variable.
2. Image builds: storefront (incl. `build:locales` in-image) and
   dashboard; assert no host `node_modules`/`.next`/`messages` leakage
   (`.dockerignore`), sizes recorded.
3. Stack smoke: `up -d` → postgres healthy → migrate → api healthy →
   storefront `/es` and `/en` 200 with API-backed content (seeded
   fixture data in the Docker DB), dashboard `/login` 200, login +
   refresh-cookie flow against the Docker API from a real browser path.
4. Image optimization: a cover URL through `/_next/image` from the
   storefront container returns 200 optimized (or the P-3 fallback
   behavior, explicitly asserted).
5. Search from the client hook (`useSearch`) proves the browser path;
   an SSR detail page proves the internal path — with API stopped, SSR
   must hit the documented error/fallback semantics, not hang.
6. Persistence: restart/recreate all services; media + DB unchanged
   (hashes re-checked); `stop` completes without kill timeout.
7. Native-flow regression: host `npm run build` for both apps still
   passes with the standalone config; type-check/lint gates green.
8. E2E: existing Playwright harness **unchanged** (host dev servers on
   3210–3212, `playwright.config.ts:39-74`); Docker smoke steps above are
   additive, not a replacement. Harness-in-container is a later phase.

## 9. Reproducible spike protocol (closes audit M-3)

Run in Phase 2 implementation, outputs attached to the PR. PowerShell,
from the worktree root; the temp copy lives outside the repo and is
deleted afterwards (junctions break Turbopack root detection — use a
real copy of `node_modules`, as Phase 1 learned).

```powershell
$spike = "$env:TEMP\nh-next-spike"
robocopy apps\storefront $spike /E /XD node_modules .next /XF .env.local next-env.d.ts tsconfig.tsbuildinfo
robocopy <host-storefront>\node_modules $spike\node_modules /E
Push-Location $spike
$env:NEXT_PUBLIC_API_URL = "http://localhost:3101/api/v1"
npm run build                                   # build:locales + next build must succeed offline of API
Select-String -Path .next\static\chunks\*.js -Pattern "localhost:3101" -List   # ≥1 client chunk (inlining)
Select-String -Path .next\server\*.js -Pattern "localhost:3101" -List -Recurse # ≥1 server chunk (SSR uses baked public today)
Pop-Location
# Internal path (needs Phase 1 stack up):
docker run --rm --network newshub_backend node:24-bookworm-slim@sha256:115c… `
  node -e "fetch('http://api:3001/api/v1/health/ready').then(r=>console.log(r.status))"
Remove-Item -Recurse -Force $spike
```

Expected evidence to attach: build route table tail, both grep hits,
internal-fetch status 200, and (after §4.1 exists) the same greps show
the server chunk reading `API_INTERNAL_URL` instead of the baked URL.

## 10. Risks and mitigations

| Risk | Impact | Mitigation in plan |
|---|---|---|
| Standalone output breaks Vercel/native build | High | Spike step 7 (§8): host builds green before merge; Vercel has no in-repo config to verify — flag for Oliver's dashboard check (P-4) |
| Optimizer cannot fetch covers locally (P-3) | Medium | Option ladder A→B→C with explicit assertions (§8.4) |
| Host ports 3000/3002 collide with native dev servers | Medium | Parameterized loopback ports (existing pattern); docs say Docker mode replaces native mode per session |
| `NEXT_PUBLIC_SITE_URL` forgotten → Vercel canonical URLs in Docker | Low | Build-arg with explicit example in §5; rendered-config assertion |
| sharp glibc memory blowup in optimizer | Low | Self-hosting docs caveat; measure RSS in smoke; `MALLOC_ARENA_MAX` only if measured |
| Media copied without DB rows reads as "missing files" | Medium | P-5 explicit decision before any copy; hash procedure (§7) |
| E2E harness assumptions (dev servers) disturbed | Medium | Harness untouched in Phase 2 (§8.8) |

## 11. Implementation order

1. Spike protocol (§9) on the unmodified apps → attach evidence (M-3 closure).
2. `output: 'standalone'` in both configs; host builds green; standalone
   smoke in a throwaway container (copy `public/`+static, `HOSTNAME=0.0.0.0`).
3. Storefront `getApiBase()` split (§4.1) + unit-level check; dashboard
   confirmed browser-only (no change).
4. P-3 spike inside the real Compose topology → pick A/B/C, record in ADR-018 addendum.
5. Dockerfiles + `.dockerignore` (per-app contexts; devDeps in builder
   for `build:locales`; `npm ci`; prune for runtime; non-root; tini via Compose).
6. Compose services + env example + healthchecks; full smoke (§8.1–8.7).
7. Media decision P-5 execution (if approved) with §7 procedure.
8. Docs sync (`deployment.md`, `getting-started.md`, this plan's status,
   ADR-018 addendum) in the same PR(s); commits partitioned like Phase 1.

## 12. Acceptance criteria (Phase 2)

- [ ] Both images build from a clean checkout context; sizes recorded.
- [ ] `docker compose up -d` brings postgres→migrate→api→frontends healthy.
- [ ] Storefront `/es` and `/en` render API-backed content via SSR-internal path.
- [ ] Browser search and dashboard login/refresh work via baked public URLs.
- [ ] A media cover loads optimized through the storefront (P-3 path asserted).
- [ ] Media procedure (§7) either executed with hash equality or explicitly waived (P-5=c).
- [ ] Native host flow unchanged: dev servers and host builds behave as today.
- [ ] Playwright harness still green from host; no CI changes.
- [ ] No secrets in images/history; loopback-only publication; non-root runtimes.

## 13. Decisions pending approval

- **P-1** Storefront `API_INTERNAL_URL` split in `getApiBase()` (§4.1) — code change, minimal. **Recommended: approve.**
- **P-2** `output: 'standalone'` in both `next.config.ts` — required for slim images. **Recommended: approve after spike step 2.**
- **P-3** Image-optimizer strategy A/B/C (§4.3) — decide from spike evidence during implementation, default A.
- **P-4** Vercel compatibility check for standalone builds (no in-repo config; Oliver to confirm from Vercel dashboard or accept local-only verification).
- **P-5** Media/DB population: (a) pg_dump restore + files, (b) files-only, (c) start empty. **Recommended: (c) unless editorial content is wanted in Docker, then (a).**
- **P-6** Host-port defaults for frontends (3000/3002 loopback, parameterized) — expected uncontroversial.

Confirmed (no approval needed, already evidenced): per-app build contexts;
Debian/glibc base parity with Phase 1; dashboard needs no internal URL;
sharp already present (no new dependency); e2e harness stays on host.

## 14. Implementation as built (executed on feat/docker-phase-1)

Decisions: P-1 implemented (storefront-only split), P-2 implemented
(standalone, spike-validated in Docker and in native temp builds), P-3
resolved as **B-lite same-origin** (below), P-4 preserved by gating
(see limits), P-5 empty Docker databases (no dumps; minimal SQL fixture
rows created *only* in the Docker DB for validation, never the seed
script), P-6 loopback parameterized ports (3000/3002 defaults; local
validation used 3100/3102 because the native stack owns 3000–3002).

### Spike evidence (closes audit M-3; commands §9, outputs measured)

1. **Browser/host → API:** host curl to the published API port returns
   media bytes (86169 B, HTTP 200); dashboard login + refresh-cookie
   rotation return 200 against the Docker API with the fixture user.
2. **Inlining:** temp build of the unmodified storefront with
   `NEXT_PUBLIC_API_URL=http://localhost:3101/api/v1` baked the URL into
   1 client chunk and 3 server chunks (grep counts reproduced).
3. **SSR inside Docker → internal DNS:** prototype storefront container
   on `newshub_backend` rendered `/es` and the fixture article via
   `API_INTERNAL_URL=http://api:3001/api/v1` (server-only split in
   `getApiBase()`), while the client search path worked through the
   same-origin rewrite. Baseline (no split) also proven: baked URL in
   server chunks — the reason the split exists.
4. **Optimizer:** with upstream `localhost:<apiPort>` the optimizer
   answered **400 in production mode even on the host** (Next SSRF guard
   blocks loopback upstreams when `NODE_ENV=production`). Option A
   (`host.docker.internal` as public origin) was tested and **rejected
   with evidence**: the Windows host cannot resolve it
   (`Resolve-DnsName` empty, curl 000), breaking browser contexts.
   Winning **B-lite**: `API_PUBLIC_URL` = storefront's own published
   origin; storefront rewrites `/api/v1/*` → `http://api:3001/api/v1/*`;
   optimizer fetches same-origin media through that rewrite. First
   attempt failed 500 (`ECONNREFUSED 127.0.0.1:3100`) because the
   container listened on 3000 while the public URL said 3100 — fixed by
   making container `PORT` equal the published host port number.
   Result: optimizer 200 `image/jpeg`, 32997 B (resized from 86169 B),
   sharp traced into the standalone output (`node_modules/sharp` present).
   The SSRF bypass (`dangerouslyAllowLocalIP`) and the rewrites are
   gated behind build env `NEXT_DOCKER_LOCAL_IMAGE_MODE=true`. After the
   Phase 2 audit correction (H-1), Compose passes that flag **empty by
   default**; only the local `.env.docker` (template:
   `.env.docker.example`) sets it to `true`. Native/Vercel builds never
   see it (verified: native temp build's routes-manifest contains no
   `api:3001`, and a Docker builder build without the flag likewise
   produces no internal rewrite — see the correction validation).

### Final topology and variables

Services added to `compose.yaml`: `storefront` (edge+backend, `PORT` =
published port, `API_INTERNAL_URL` runtime-only — deliberately absent
from the builder stage, audit M-4) and `dashboard` (edge only — its
server never calls the API). Neither frontend depends on the API
starting first (audit M-1). Build args: storefront in-app
`NEXT_PUBLIC_API_URL` set from host override
`NEXT_PUBLIC_API_URL_STOREFRONT` (default same-origin
`http://localhost:<storefrontPort>/api/v1`), `NEXT_PUBLIC_SITE_URL`,
`NEXT_DOCKER_LOCAL_IMAGE_MODE` (empty unless the local env sets it —
audit H-1); dashboard in-app `NEXT_PUBLIC_API_URL` from host override
`NEXT_PUBLIC_API_URL_DASHBOARD` (derived from `API_HOST_PORT`),
`NEXT_PUBLIC_STOREFRONT_URL` from the storefront port.
API service: `API_PUBLIC_URL` now derives from `STOREFRONT_HOST_PORT`
(explicit value still wins for production), and CORS origins derive
from the frontend ports (M-1 pattern extended). Healthchecks: node
fetch to `/es` (storefront, accepts 307) and `/login` (dashboard).

Startup/shutdown: `docker compose --env-file .env.docker up -d` runs
the one-shot `migrate` first (idempotent on the Docker DB) and starts
the API after its success; frontends do not wait for the API.
`restart: unless-stopped` resurrects services after Docker Desktop
restarts — use `compose stop` for a lasting stop. **Never `down -v`**
on project `newshub` (destroys `newshub_pgdata`/`newshub_media`).

### Media migration (executed per §7)

Origin re-hashed and matched the §7 baseline exactly (4/4); destination
confirmed empty; copied with `cp -rn` (no-clobber) as user `node` via a
throwaway container (origin bind read-only); destination SHA256s match
origin byte-for-byte; tree owned `node:node`; originals untouched.
Serving proven three ways: API container internal fetch, host via
published API port (86169 B), and storefront optimizer (200, resized).
Persistence proven across a full stack restart (hash unchanged).
Note: copied files have exactly one referencing fixture row created for
validation; the other three files are present but unreferenced in the
Docker DB (P-5 = no editorial DB import), which is intentional.

### Validation results (summary)

Full stack healthy (postgres/api/storefront/dashboard); `/es` + `/en`
home and article pages render the fixture via SSR; client search via
same-origin rewrite returns the fixture; optimizer 200; dashboard
`/login` 200 and API login/refresh 200 (real browser UI interaction:
**NOT RUN** — no browser tool in this environment; API auth path proven
by curl with cookie jar). Native compatibility in temp copies with
copied `node_modules` (nothing installed in the repo): storefront and
dashboard `type-check`/`lint`/`build` all exit 0; standalone `server.js`
produced natively; no Docker URLs baked into native builds. No
`prettier` exists in any lockfile — gate NOT RUN (eslint is the repo's
formatter-adjacent gate). Secret grep over all image histories: 0 hits.
Playwright harness untouched and NOT RUN against Docker (by design §8.8).

### Known limitations / pending gates

- **Vercel (P-4): NOT RUN.** No Vercel config exists in-repo and none was
  created. Local evidence: native builds pass with the standalone config
  and without Docker-only rewrites. Oliver should confirm the first
  Vercel preview/production deploy from the Vercel dashboard before
  considering P-4 closed.
- Browser-driven dashboard login UI and client-side search interaction:
  NOT RUN (no browser available); network paths proven via curl.
- Storefront container `PORT` must equal its published host port for the
  optimizer self-fetch; overriding only one side breaks image serving
  (documented in `compose.yaml`).
- Images: storefront 472 MB, dashboard 451 MB (standalone still carries
  traced deps + sharp); optimization deferred.
- Fixture rows exist only in the Docker DB (`newshub_dev`): one editor
  user, one category, one media asset, one published article (es/en).
  They are validation data in the isolated volume, not seed output;
  removing them is a deliberate `DELETE` decision for the owner.
- Production remains gated on real public origins (P-3 production half):
  with public `API_PUBLIC_URL`/`NEXT_PUBLIC_API_URL` the Docker-local
  rewrites/bypass simply stay off.

# Analytics

## 1. Status

Two tiers, do not conflate (details in §2):

- **Tier 1 — `EXISTS` (implemented)**: computed from the existing list
  endpoints (`GET /editorial/articles|opinions`, `GET /editorial/categories`)
  and shipped on the Overview/Analytics surfaces (roadmap Increment 9).
- **Tier 2 — `MISSING`**: event analytics (`view|impression|click|popular`
  tables/endpoints) and everything derived from real readership signals.
  Mockup Home KPIs (Drafts/Published/Featured/Breaking + weekly bars +
  ES/EN donut + activity + review queue) were SIM numbers over `mock.js`
  — layout D-UX, data SIM; the shipped Tier-1 widgets replaced them with
  honestly labeled computed counts.

## 2. Two tiers (do not conflate)

### Tier 1 — Available now (no new backend)

Computed from existing list endpoints (`GET /editorial/articles|opinions`, `GET /editorial/categories`):

- Status counts (drafts/review/published/archived), curation counts (featured/breaking), locale coverage (`es` vs `es+en` vs missing EN), per-category published counts, publishing activity (from `createdAt/updatedAt/publishedAt`), review-queue age.
- Overview wires these first. Weekly bars use publish-week buckets client-side; donut uses translation presence. Trends stay static until event data exists — never fabricate deltas.

### Tier 2 — Requires future infrastructure (`API REQUIRED + DB REQUIRED`)

Article views, top articles, traffic by category, content performance, editorial productivity (time-in-review, publishes per author), language distribution of reads. Needs event ingestion (storefront beacons → API → aggregate tables), privacy review, and retention policy — all `OPEN DECISION`. Chart library choice (`OPEN DECISION`; mockup settings proposes CSS vs Chart.js — proposal: CSS/SVG for Tier 1, evaluate Chart.js only when Tier 2 series need it).

## 3. UI obligations

KPI cards (count + label + honest trend slot marked `pending events` when unavailable), bars/donut as pure CSS/SVG (mockup pattern), review queue with age, loading/empty/error demos preserved. Every metric labels its source tier so editors never mistake computed counts for readership.

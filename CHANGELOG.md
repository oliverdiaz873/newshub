# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-16

First stable release of Newshub: a bilingual (Spanish/English) digital
news platform with a public storefront, an editorial back-office and a
REST API backed by PostgreSQL, running in production on Vercel
(frontends), Render (API), Neon (PostgreSQL) and Tigris (media storage).
See [README.md](README.md) and
[docs/deployment.md](docs/deployment.md#production-topology-current) for
the current topology.

### Added

- Editorial platform: draft → review → published workflow for articles
  and opinions with scheduling, bulk operations, planning, notifications,
  append-only version history with restore, immutable audit log and
  outbound syndication webhooks (business rules BR-001…BR-025 in
  [apps/api/docs/business-rules.md](apps/api/docs/business-rules.md)).
- Published-content edit protection: published articles and opinions are
  locked in the editor and ordinary `PATCH` edits are rejected with
  `409 published_edit_forbidden` (unpublish first; BR-024/BR-025, #97).
- Public storefront: home, category pages fed from the API (#87),
  article/opinion detail, accent-insensitive search, legal pages and
  sitemap/robots, fully bilingual via `next-intl`.
- Docker deployment readiness and local container topology (ADR-018,
  #89): API/dashboard/storefront images plus `compose.yaml`,
  `compose.prod.yaml` and `compose.e2e.yaml` stacks.
- Same-origin dashboard API proxy (`/api/v1`) for production cookie
  authentication (#91).
- Persistent media storage in a private Tigris bucket, served through
  the API media proxy route (#93); filesystem provider remains the
  local development default.
- Full documentation set: architecture (with deployment diagram, #96),
  deployment/env-var inventory, security controls, getting-started
  guide, backup/restore runbook and final documentation audit (#94).

### Security

- Server-side CSRF protection on cookie-authenticated endpoints
  (login, refresh, logout): allowlisted `Origin` plus
  `X-Requested-With` header, Bearer exempt, fail-closed in production
  (#98; client header since #92).
- Unified refresh-cookie attributes for creation and clearing
  (`httpOnly`, `sameSite=lax`, `secure` in production, path-scoped) (#98).
- Production dashboard builds fail fast when `NEXT_PUBLIC_API_URL` is
  missing or invalid, instead of silently falling back to localhost
  (#98; CI dashboard job now provides the variable explicitly).
- Secure first-admin bootstrap and destructive-seed guard (#90).
- JWT access tokens with rotating HttpOnly refresh cookies, role
  guards (`admin`, `editor`, `reviewer`), strict CORS origins,
  throttling, security headers and an audit gate in CI.

### Fixed

- Storefront error and not-found boundaries render translated copy
  (#88).
- Syndication unpublish tombstone timing flake in E2E synchronization
  (#95).

### Known limitations

- Recorded technical debt (history/audit and media UX caps, audit
  presentation, retention) — see
  [docs/technical-debt.md](docs/technical-debt.md) (TD-001…TD-017,
  TD-030 known flaky).
- No scheduled/offsite backups and no PITR promised (manual runbook
  only); Render free-plan cold starts can add ~1 minute after idle;
  the `render.yaml` Blueprint is prepared but not applied (production
  is configured in the hosting panels); Vercel previews have no
  isolated API (build-only by design). See
  [docs/deployment.md#known-limitations](docs/deployment.md#known-limitations).
- ADR-012 (single source of truth) remains `Proposed` with its formal
  gates pending; the storefront static-data fallback stays as a
  documented development quarantine (see [docs/adr/README.md](docs/adr/README.md)).

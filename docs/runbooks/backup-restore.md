# Backup & Restore Runbook (P0-4)

Manual disaster-recovery procedure for the NewsHub PostgreSQL database
plus the API media tree. No scheduling, offsite storage, PITR, or
CI-driven backups — those are explicitly out of scope.

## Prerrequisitos

- Node.js 22+ (scripts use stdlib only).
- PostgreSQL client tools (`pg_dump`, `pg_restore`, `psql`, v15+), either on
  `PATH` or via `PG_BIN_DIR` (e.g. `PG_BIN_DIR=C:\Users\dell\pgsql\bin`).
- `DATABASE_URL` pointing at the source database (password via URL or
  `PGPASSWORD`). The operator running the drill needs `CREATEDB` on the
  cluster (to create/drop the scratch database).
- Local note (Windows): if backends spawned from a `pg_ctl`-detached
  postmaster die with `0xC0000142`, run `postgres.exe -D <data> -p 5433`
  in the foreground instead (observed in this dev setup; single-user mode
  can confirm engine/data health independently).

## RPO / RTO

- **RPO:** time since the last manual backup. Recommended cadence for this
  stage: one manual backup before every release/migration, daily otherwise.
- **RTO:** dominated by `pg_restore` + media copy. Measured ~5s for the
  current data volume (42 articles + media tree) in the drill below.
- **Last drill:** 2026-09-09 against `newshub_e2e` — `DRILL OK in 5.3s`,
  source untouched, 12/12 tables verified, media copy path verified
  (live `storage/` holds only empty key dirs, so the copy was additionally
  exercised with fixture files: 2/2 preserved with structure).

## Backup

```bash
cd apps/api
DATABASE_URL="postgresql://postgres@localhost:5433/newshub_e2e" \
  npm run backup -- --out=./backups/manual-2026-09-09
```

Produces `<out>/db.dump` (`pg_dump -Fc`), `<out>/media/` (copy of
`MEDIA_DIR`, default `./storage`) and `<out>/manifest.json` with per-table
row counts. `./backups/` is gitignored — move the dir to safe storage.

## Restore (verification only — never onto the source)

```bash
cd apps/api
node scripts/restore.mjs \
  --backup=./backups/manual-2026-09-09 \
  --target="postgresql://postgres@localhost:5433/newshub_restore_check"
```

The script refuses when the target name equals the manifest source or when
the target already exists, restores into a fresh scratch database, compares
all 12 domain tables against the manifest, then drops the scratch database
(unless `--keep`). Exit non-zero on any mismatch.

## Drill completo (reproducible, seguro)

```bash
cd apps/api
DATABASE_URL="postgresql://postgres@localhost:5433/newshub_e2e" \
  PG_BIN_DIR="C:\Users\dell\pgsql\bin" \
  npm run backup:drill
```

Runs backup → restore → verify → drop scratch DB → remove temp workdir,
printing `DRILL OK in <s>s (source untouched)`. Use `--keep` to preserve
the workdir and scratch DB for inspection.

## Verificación

Success = `DRILL OK` plus a `counts:` line showing all 12 tables with
`actual (want expected)` equal. Any mismatch aborts non-zero and the
scratch database is still dropped.

## Docker deployment (Phase 4)

For the containerized deployment (`compose.yaml` +
`compose.prod.yaml`, ADR-018) the database and media live in the named
volumes `newshub_prod_pgdata` / `newshub_prod_media` (or their
`PROD_*_VOLUME` overrides). **Mandatory rule: take a backup with this
procedure before any migration that touches real data** — Prisma
migrations are forward-only (`migrate deploy` has no down path), so
the pre-migration dump below is the rollback boundary. No scheduled,
offsite or cloud backups are implemented yet (future hosting
decision); until then, copy each backup off the Docker host manually.

PostgreSQL backup (binary-safe redirect; run on the Docker host):

```bash
mkdir -p ./backups/prod-<date>
docker compose -p newshub-prod -f compose.yaml -f compose.prod.yaml \
  --env-file .env.production exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > ./backups/prod-<date>/db.dump
sha256sum ./backups/prod-<date>/db.dump   # record with the backup
```

Media backup (volume tree, hashes to verify after restore):

```bash
docker run --rm -v newshub_prod_media:/data:ro \
  -v "$PWD/backups/prod-<date>":/out \
  node:24-bookworm-slim sh -c 'cp -a /data/media/. /out/media/'
find ./backups/prod-<date>/media -type f -exec sha256sum {} +
```

Restore drill (isolated scratch only — never onto the source):

```bash
docker run -d --name nh-backupcheck-pg \
  -e POSTGRES_USER=newshub -e POSTGRES_PASSWORD=<scratch-only> \
  -e POSTGRES_DB=newshub_prod \
  -p 127.0.0.1:3215:5432 -v newshub_backupcheck_pgdata:/var/lib/postgresql/data \
  postgres:17.11-bookworm@sha256:665dc7b37ac52a17e298511414c21d23ffa4e6a6ef6225b3e5d59c7afb35e994
docker cp ./backups/prod-<date>/db.dump nh-backupcheck-pg:/tmp/db.dump
docker exec nh-backupcheck-pg pg_restore -U newshub -d newshub_prod /tmp/db.dump
docker exec nh-backupcheck-pg psql -U newshub -d newshub_prod \
  -c "SELECT count(*) FROM _prisma_migrations;"   # expect 15
# media: copy ./backups/prod-<date>/media into a scratch volume with a
# throwaway container, then sha256sum and compare with the listing above.
docker rm -f nh-backupcheck-pg && docker volume rm newshub_backupcheck_pgdata
```

This exact drill was executed during Phase 4 against the simulated
production stack: dump taken via `exec pg_dump -Fc`, SHA-256 recorded,
restored into an ephemeral `newshub_backupcheck_*` PostgreSQL
(15 migrations, 22 tables and the fixture user verified), and the
uploaded media file restored with an identical SHA-256. Drill
resources were removed afterwards; development volumes were untouched.

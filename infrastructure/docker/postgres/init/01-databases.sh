#!/bin/sh
# Runs only on first initialization (empty data volume), via the official
# postgres entrypoint's /docker-entrypoint-initdb.d mechanism.
# Creates the auxiliary databases the local/CI flows expect alongside
# POSTGRES_DB (newshub_dev): newshub_test (jest e2e) and newshub_e2e
# (Playwright harness, Phase 3). This script never runs against a
# populated volume and touches no existing database.
set -eu

for db in newshub_test newshub_e2e; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -c "CREATE DATABASE \"$db\""
done

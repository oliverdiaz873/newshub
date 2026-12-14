# syntax=docker/dockerfile:1
#
# Newshub API — multi-stage build (Phase 1: PostgreSQL + API + migrate only).
# Base pinned by digest (verified via `docker buildx imagetools inspect
# node:24-bookworm-slim`); Debian/glibc is required for the native
# dependencies (sharp, argon2) and the Prisma engine.

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app
# openssl: runtime requirement of the Prisma engine on Debian.
# ca-certificates: outbound webhook TLS (syndication delivery).
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# --- deps: reproducible install from the committed lockfile -----------------
FROM base AS deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
# Generate the Prisma client inside the image (native engine must match the
# Linux/glibc runtime; never copy the host's node_modules).
COPY prisma ./prisma
# Placeholder URL only satisfies `prisma generate`; no connection is made and
# the real DATABASE_URL is injected at runtime by Compose.
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" DATABASE_URL_UNPOOLED="postgresql://build:build@localhost:5432/build" npx prisma generate

# --- builder: production compile with the project's real build script -------
FROM deps AS builder
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# --- prod-deps: node_modules pruned to production dependencies --------------
FROM deps AS prod-deps
RUN npm prune --omit=dev

# --- migrate: one-shot `prisma migrate deploy` (never run by the API) -------
FROM base AS migrate
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY prisma ./prisma
USER node
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

# --- seed: deterministic E2E/dev fixtures (compose.e2e.yaml only) ------------
# Reuses the project's real seed script; src/ is copied because seed.ts
# imports from src/modules/auth/password. Never used by the dev stack.
FROM migrate AS seed
COPY src ./src
CMD ["./node_modules/.bin/tsx", "prisma/seed.ts"]

# --- runtime: slim production image ------------------------------------------
FROM base AS runtime
# NOTE (Fase 5): PORT is deliberately NOT set here. Render assigns it
# dynamically at runtime (default 10000) and the app reads $PORT (falling back
# to 3001 when unset, as local Docker Compose does by setting PORT itself).
# EXPOSE below is documentation only; Render binds/forwards to $PORT.
ENV NODE_ENV=production \
    MEDIA_DIR=/data/media
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
# StorageService creates MEDIA_DIR if missing; pre-create it owned by the
# non-root user so the named volume inherits writable ownership on first use.
RUN mkdir -p /data/media && chown node:node /data/media
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]

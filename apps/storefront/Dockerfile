# syntax=docker/dockerfile:1
#
# Newshub Storefront — multi-stage build (Phase 2, standalone output).
# NEXT_PUBLIC_* values are inlined by Next at build time, so this image is
# environment-specific by construction; Compose passes the right values
# per environment as build args. No internal Docker URL is ever baked
# into a public variable: NEXT_PUBLIC_API_URL is the browser-reachable
# (same-origin in local Docker) URL, and SSR uses the runtime-only
# API_INTERNAL_URL instead.

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

# --- deps: reproducible install from the committed lockfile -----------------
FROM base AS deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

# --- builder: `npm run build` = build:locales (tsx, devDep) + next build ----
FROM deps AS builder
COPY . .
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_DOCKER_LOCAL_IMAGE_MODE
# NOTE (M-4): API_INTERNAL_URL is deliberately NOT set in the builder.
# It is a runtime-only variable (Compose environment); the Docker-local
# rewrite destination falls back to its http://api:3001/api/v1 default
# in next.config.ts, which is evaluated at build time.
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    NEXT_DOCKER_LOCAL_IMAGE_MODE=$NEXT_DOCKER_LOCAL_IMAGE_MODE \
    NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# --- runtime: standalone server only -----------------------------------------
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/.next/standalone ./
RUN chown -R node:node /app
USER node
# Documentation only: the real port is the PORT env (Compose sets it to the
# published host port number; see compose.yaml for why they must match).
EXPOSE 3000
CMD ["node", "server.js"]

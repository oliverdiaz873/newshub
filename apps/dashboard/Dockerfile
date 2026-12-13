# syntax=docker/dockerfile:1
#
# Newshub Dashboard — multi-stage build (Phase 2, standalone output).
# The dashboard talks to the API only from the browser (see
# shared/api/auth.tsx, a client module), so there is deliberately no
# API_INTERNAL_URL here: NEXT_PUBLIC_* build-time values are the whole
# contract, and they must be browser-reachable origins.

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

# --- deps: reproducible install from the committed lockfile -----------------
FROM base AS deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

# --- builder: the project's real build (`next build`) ------------------------
FROM deps AS builder
COPY . .
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_STOREFRONT_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_STOREFRONT_URL=$NEXT_PUBLIC_STOREFRONT_URL \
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
# Documentation only: the real port is the PORT env set by Compose.
EXPOSE 3002
CMD ["node", "server.js"]

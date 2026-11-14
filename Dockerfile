# Multi-stage build for the Next.js standalone server.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# `next build` type-checks the whole project in one process (about 2.2 GB); Node's default heap can stop
# near 1.5 GB (#513). Build stage only: the runner image below does not inherit it.
ENV NODE_OPTIONS=--max-old-space-size=4096
# Browser telemetry settings are built into the client code (docs/TELEMETRY.md). All optional.
# The Sentry token only uploads source maps and stays in this build stage, not in the runner image.
ARG NEXT_PUBLIC_SENTRY_DSN NEXT_PUBLIC_SENTRY_ENVIRONMENT NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE \
    NEXT_PUBLIC_POSTHOG_KEY NEXT_PUBLIC_POSTHOG_HOST SENTRY_AUTH_TOKEN SENTRY_ORG SENTRY_PROJECT SENTRY_RELEASE
# Where dish photos are served from, for next/image's allowlist (next.config.ts). Also runtime env.
ARG STORAGE_PUBLIC_BASE_URL STORAGE_S3_ENDPOINT STORAGE_S3_BUCKET
# Public site URL for metadata (canonical, og:image). Read at build time by src/lib/marketing/site-url.ts.
ARG SITE_URL ORDER_BASE_URL
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build
# One-off database jobs run with `node jobs/<name>.mjs` in the app container (scripts/esb-menu-reset.mts).
RUN npm run jobs:build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
# The commit this image was built from, read back by GET /api/health so a person can tell which build runs.
ARG APP_COMMIT
ENV APP_COMMIT=$APP_COMMIT
ENV HOSTNAME=0.0.0.0
RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# Applied on start when MIGRATE_ON_START=true (ADR-031).
COPY --from=builder /app/db/migrations ./db/migrations
COPY --from=builder /app/jobs ./jobs
USER nextjs
EXPOSE 3000
# 127.0.0.1 (not localhost) — alpine resolves localhost to ::1 while the server binds IPv4.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/ || exit 1
CMD ["node", "server.js"]

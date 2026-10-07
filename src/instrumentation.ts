/*
 * Server start-up hook (Next.js instrumentation).
 *
 * Starts Sentry for the Node.js and edge runtimes when SENTRY_DSN (or NEXT_PUBLIC_SENTRY_DSN) is set,
 * and reports every error a page, route handler or server action throws. See docs/TELEMETRY.md.
 *
 * With MIGRATE_ON_START=true it applies pending database migrations first (ADR-031); if that fails
 * the process exits, so a deploy never serves pages against an old schema.
 *
 * Then starts the Counter live server with the Next.js server (ADR-027). Only in the Node.js runtime,
 * only with a database, and not while building. When the port is taken or the database is down the
 * server logs it and Counter keeps working by polling the API.
 */

import * as Sentry from "@sentry/nextjs";
import { SENTRY_DATA_COLLECTION, releaseOption, serverSentrySettings } from "@/lib/telemetry/config";
import { scrubSentryEvent } from "@/lib/telemetry/scrub";

function startSentry() {
  const settings = serverSentrySettings();
  if (!settings) return;
  Sentry.init({
    dsn: settings.dsn,
    environment: settings.environment,
    ...releaseOption(settings.release),
    tracesSampleRate: settings.tracesSampleRate,
    dataCollection: SENTRY_DATA_COLLECTION,
    initialScope: { tags: { runtime: process.env.NEXT_RUNTIME ?? "nodejs" } },
    beforeSend: (event) => scrubSentryEvent(event),
  });
}

export async function register() {
  startSentry();

  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return;

  const { migrateOnStart, migrateOnStartEnabled } = await import("@/server/db/migrate-on-start");
  if (migrateOnStartEnabled()) {
    const { Client } = await import("pg");
    try {
      const applied = await migrateOnStart(new Client({ connectionString }));
      console.log(applied.length ? `migrations: applied ${applied.join(", ")}` : "migrations: database is up to date");
    } catch (error) {
      console.error("migrations: failed; stopping so the old schema is not served", { error: error instanceof Error ? error.message : String(error) });
      Sentry.captureException(error, { tags: { service: "migrations" } });
      await Sentry.flush(2000);
      process.exit(1);
    }
  }

  if (process.env.COUNTER_LIVE === "off") return;

  const [{ startLiveServer }, { getDb }, { counterLivePort }] = await Promise.all([
    import("@/server/counter/live"),
    import("@/server/db/client"),
    import("@/lib/counter/live-port"),
  ]);
  try {
    // Sockets close with the process; no signal handler, which would stop Next's own shutdown.
    await startLiveServer({ db: getDb(), connectionString, port: counterLivePort() });
  } catch (error) {
    console.warn("counter live: not started; Counter falls back to polling", { error: error instanceof Error ? error.message : String(error) });
    Sentry.captureMessage("counter live server not started", { level: "warning", tags: { service: "counter" } });
  }
}

export const onRequestError = Sentry.captureRequestError;

/*
 * Server start-up hook (Next.js instrumentation). Starts Sentry for the Node.js and edge runtimes
 * when SENTRY_DSN (or NEXT_PUBLIC_SENTRY_DSN) is set, and reports every error a page, route handler
 * or server action throws. See docs/TELEMETRY.md.
 */

import * as Sentry from "@sentry/nextjs";
import { SENTRY_DATA_COLLECTION, serverSentrySettings } from "@/lib/telemetry/config";
import { scrubSentryEvent } from "@/lib/telemetry/scrub";

export function register() {
  const settings = serverSentrySettings();
  if (settings) {
    Sentry.init({
      dsn: settings.dsn,
      environment: settings.environment,
      release: settings.release,
      tracesSampleRate: settings.tracesSampleRate,
      dataCollection: SENTRY_DATA_COLLECTION,
      initialScope: { tags: { runtime: process.env.NEXT_RUNTIME ?? "nodejs" } },
      beforeSend: (event) => scrubSentryEvent(event),
    });
  }
}

export const onRequestError = Sentry.captureRequestError;

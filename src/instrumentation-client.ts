/*
 * Runs in the browser before the app becomes interactive (Next.js instrumentation-client). Starts
 * Sentry when NEXT_PUBLIC_SENTRY_DSN is set and PostHog when NEXT_PUBLIC_POSTHOG_KEY is set; with
 * neither, nothing is sent anywhere. See docs/TELEMETRY.md.
 */

import * as Sentry from "@sentry/nextjs";
import { loadPostHog } from "@/lib/telemetry/browser";
import { SENTRY_DATA_COLLECTION, browserSentrySettings, releaseOption } from "@/lib/telemetry/config";
import { scrubSentryEvent, scrubUrl } from "@/lib/telemetry/scrub";
import { TUNNEL_PATH } from "@/lib/telemetry/tunnel";

const sentry = browserSentrySettings();

if (sentry) {
  Sentry.init({
    dsn: sentry.dsn,
    // Our own domain first, so ad blockers on guests' phones do not drop reports (src/app/monitoring).
    tunnel: TUNNEL_PATH,
    environment: sentry.environment,
    ...releaseOption(sentry.release),
    tracesSampleRate: sentry.tracesSampleRate,
    // No cookies, bodies, query strings or user details; scrubSentryEvent removes what slips through.
    dataCollection: SENTRY_DATA_COLLECTION,
    // Session replay records the screen, which shows customers' names at the counter and in CRM.
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend: (event) => scrubSentryEvent(event),
    beforeBreadcrumb: (crumb) => {
      if (crumb.data?.url && typeof crumb.data.url === "string") crumb.data.url = scrubUrl(crumb.data.url);
      if (crumb.data?.to && typeof crumb.data.to === "string") crumb.data.to = scrubUrl(crumb.data.to);
      if (crumb.data?.from && typeof crumb.data.from === "string") crumb.data.from = scrubUrl(crumb.data.from);
      return crumb;
    },
  });
}

void loadPostHog();

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;

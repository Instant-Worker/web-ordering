/*
 * Telemetry in the browser: Servana Order, the Studio pages and the Counter app (also inside the
 * Android shell's WebView). PostHog is loaded only when NEXT_PUBLIC_POSTHOG_KEY is set, after the
 * page is interactive, so guests on a slow connection download nothing extra when analytics is off.
 * Events tracked before it loads wait in a short queue.
 */

import * as Sentry from "@sentry/nextjs";
import type { PostHog } from "posthog-js";
import { useEffect, useState } from "react";
import { browserPostHogSettings } from "./config";
import type { EventProps, TelemetryEvent, TelemetryService } from "./events";
import { flagDefault, resolveFlag, type FeatureFlag } from "./flags";
import { scrubProperties } from "./scrub";

type Call = (posthog: PostHog) => void;

let client: PostHog | null = null;
let loading: Promise<PostHog | null> | null = null;
const pending: Call[] = [];
const MAX_PENDING = 100;

function withPostHog(call: Call): void {
  if (client) return call(client);
  if (!browserPostHogSettings()) return;
  if (pending.length < MAX_PENDING) pending.push(call);
  void loadPostHog();
}

/** Starts PostHog once per page load. Safe to call repeatedly and without a key. */
export function loadPostHog(): Promise<PostHog | null> {
  const settings = browserPostHogSettings();
  if (!settings || typeof window === "undefined") return Promise.resolve(null);
  loading ??= import("posthog-js").then(({ default: posthog }) => {
    posthog.init(settings.key, {
      api_host: settings.host,
      defaults: "2025-05-24",
      // Guests stay anonymous; only staff who sign in get a person profile, keyed by user id.
      person_profiles: "identified_only",
      capture_pageview: "history_change",
      capture_pageleave: true,
      // Clicks are captured, but never the text or attributes on screen: a CRM list or a cashier's
      // order holds customers' names.
      autocapture: true,
      mask_all_text: true,
      mask_all_element_attributes: true,
      disable_session_recording: true,
      disable_surveys: true,
      before_send: (event) => {
        if (!event) return event;
        event.properties = scrubProperties(event.properties);
        if (event.$set) event.$set = scrubProperties(event.$set);
        if (event.$set_once) event.$set_once = scrubProperties(event.$set_once);
        return event;
      },
    });
    client = posthog;
    for (const call of pending.splice(0)) call(posthog);
    return posthog;
  }).catch((error: unknown) => {
    // An ad blocker or a flaky network: analytics is lost for this visit, the page carries on.
    Sentry.addBreadcrumb({ category: "telemetry", level: "warning", message: `PostHog did not load: ${String(error)}` });
    return null;
  });
  return loading;
}

/** Records one event from the catalogue in src/lib/telemetry/events.ts. */
export function track<E extends TelemetryEvent>(event: E, properties: EventProps<E>): void {
  withPostHog((posthog) => posthog.capture(event, properties as Record<string, unknown>));
}

export interface BrowserContext {
  service: TelemetryService;
  merchantId?: string | null;
  merchantSlug?: string | null;
  storeId?: string | null;
  deviceId?: string | null;
}

/**
 * Tags everything this page sends from now on with the service, merchant and store: PostHog as super
 * properties and groups, Sentry as tags. Called by each service's root client component.
 */
export function setTelemetryContext(context: BrowserContext): void {
  // Only what is known here; a layout without a merchant must not wipe the one a nested layout set.
  const tags = Object.fromEntries(
    Object.entries({
      service: context.service,
      merchant_id: context.merchantId,
      merchant_slug: context.merchantSlug,
      store_id: context.storeId,
      device_id: context.deviceId,
    }).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""),
  );
  Sentry.setTags(tags);
  withPostHog((posthog) => {
    posthog.register(tags);
    if (context.merchantId) posthog.group("merchant", context.merchantId, context.merchantSlug ? { slug: context.merchantSlug } : undefined);
    if (context.storeId) posthog.group("store", context.storeId);
  });
}

/** A signed-in staff member. Only the user id and role leave the browser, never a name or email. */
export function identifyStaff(userId: string, role: string | null): void {
  Sentry.setUser({ id: userId });
  withPostHog((posthog) => {
    if (posthog.get_distinct_id() !== userId) posthog.identify(userId, role ? { role } : undefined);
  });
}

/** After sign-out, so the next person on a shared tablet is not counted as the previous one. */
export function forgetStaff(): void {
  Sentry.setUser(null);
  withPostHog((posthog) => posthog.reset());
}

/** Reports an error a component caught and handled, which Sentry would otherwise never see. */
export function reportError(error: unknown, context: Record<string, string | number | boolean | null> = {}): void {
  Sentry.captureException(error, { extra: context });
}

/**
 * A feature flag for the current visitor. Starts at the flag's default and updates once PostHog has
 * answered, so the first render never waits on the network.
 */
export function useFeatureFlag(flag: FeatureFlag): boolean {
  const [enabled, setEnabled] = useState(() => (client ? resolveFlag(flag, client.getFeatureFlag(flag)) : flagDefault(flag)));
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    withPostHog((posthog) => {
      if (cancelled) return;
      unsubscribe = posthog.onFeatureFlags(() => setEnabled(resolveFlag(flag, posthog.getFeatureFlag(flag))));
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [flag]);
  return enabled;
}


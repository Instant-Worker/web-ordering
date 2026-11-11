/*
 * Server-side telemetry: PostHog events and flags, Sentry reports for errors that are caught and
 * handled (thrown ones reach Sentry through onRequestError in src/instrumentation.ts). Every function
 * is a no-op without POSTHOG_KEY/NEXT_PUBLIC_POSTHOG_KEY or a Sentry DSN, and none of them throws:
 * analytics must never fail an order, a payment or a Studio save. See docs/TELEMETRY.md.
 */

import * as Sentry from "@sentry/nextjs";
import { PostHog } from "posthog-node";
import { serverPostHogSettings } from "@/lib/telemetry/config";
import { serviceOf, type EventProps, type TelemetryEvent, type TelemetryService } from "@/lib/telemetry/events";
import { flagDefault, resolveFlag, type FeatureFlag } from "@/lib/telemetry/flags";
import { scrubProperties } from "@/lib/telemetry/scrub";

/** Who an event is about: a staff user id, or a `system:<job>` id for scheduled work. */
export interface Actor {
  distinctId: string;
  merchantId?: string | null;
  storeId?: string | null;
}

export const systemActor = (job: string): Actor => ({ distinctId: `system:${job}` });

export interface RecordedEvent {
  event: TelemetryEvent;
  distinctId: string;
  properties: Record<string, unknown>;
  groups: Record<string, string>;
}

const FLAG_TIMEOUT_MS = 1500;
/** An answer is reused this long, so a page that asks on every render waits on PostHog once a minute at most. */
const FLAG_CACHE_MS = 60_000;
const flagCache = new Map<string, { value: boolean; expiresAt: number }>();

let client: PostHog | null | undefined;
let recorder: RecordedEvent[] | null = null;
let flagOverrides: Partial<Record<FeatureFlag, boolean>> | null = null;

function posthog(): PostHog | null {
  if (client !== undefined) return client;
  const settings = serverPostHogSettings();
  client = settings
    ? new PostHog(settings.key, {
        host: settings.host,
        secretKey: settings.secretKey,
        flushAt: 20,
        // Events are batched in memory; a restart can lose the last few seconds of them.
        flushInterval: 5_000,
        featureFlagsPollingInterval: 60_000,
        traces: { serviceName: "servana", environment: process.env.NODE_ENV ?? "development" },
        // The server's address is not the guest's or the cashier's; don't let it set their location.
        disableGeoip: true,
      })
    : null;
  return client;
}

/** Measures an operation in PostHog's distributed tracing view when configured, with no telemetry dependency. */
export function withServerSpan<T>(name: string, operation: () => T): T {
  const ph = posthog();
  return ph ? ph.withSpan(name, operation) : operation();
}

function groupsOf(actor: Actor): Record<string, string> {
  const groups: Record<string, string> = {};
  if (actor.merchantId) groups.merchant = actor.merchantId;
  if (actor.storeId) groups.store = actor.storeId;
  return groups;
}

/** Records one event from the catalogue in src/lib/telemetry/events.ts. */
export function trackServer<E extends TelemetryEvent>(event: E, properties: EventProps<E>, actor: Actor): void {
  const groups = groupsOf(actor);
  const scrubbed = scrubProperties({
    ...(properties as Record<string, unknown>),
    service: serviceOf(event),
    ...(actor.merchantId ? { merchant_id: actor.merchantId } : {}),
    ...(actor.storeId ? { store_id: actor.storeId } : {}),
    // System jobs, devices and anonymous attempts are not people; don't create a person profile for them.
    ...(/^(system|device|anonymous):/.test(actor.distinctId) ? { $process_person_profile: false } : {}),
  });
  if (recorder) {
    recorder.push({ event, distinctId: actor.distinctId, properties: scrubbed, groups });
    return;
  }
  try {
    posthog()?.capture({ distinctId: actor.distinctId, event, properties: scrubbed, groups });
  } catch (error) {
    Sentry.captureException(error, { tags: { telemetry: "posthog_capture" } });
  }
}

/**
 * A feature flag for a staff user or system job, scoped by merchant and store. Falls back to the
 * flag's default when PostHog is off, slow (1.5 s) or failing.
 */
export async function isFlagEnabled(flag: FeatureFlag, actor: Actor): Promise<boolean> {
  if (flagOverrides && flag in flagOverrides) return flagOverrides[flag]!;
  const ph = posthog();
  if (!ph) return flagDefault(flag);
  const groups = groupsOf(actor);
  const key = JSON.stringify([flag, actor.distinctId, groups]);
  const cached = flagCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  // The DOM typing (which CI's typecheck has picked) returns a number; Node's handle has unref().
  let timer: (ReturnType<typeof setTimeout> & { unref?: () => void }) | undefined;
  try {
    const value = await Promise.race([
      ph.getFeatureFlag(flag, actor.distinctId, { groups, disableGeoip: true }),
      new Promise<undefined>((resolve) => {
        const handle = setTimeout(() => resolve(undefined), FLAG_TIMEOUT_MS) as NonNullable<typeof timer>;
        // A slow flag call must not hold the process open.
        handle.unref?.();
        timer = handle;
      }),
    ]);
    const enabled = resolveFlag(flag, value);
    // A timeout is not an answer; ask again next time rather than keeping the default for a minute.
    if (value !== undefined) {
      if (flagCache.size > 5_000) flagCache.clear();
      flagCache.set(key, { value: enabled, expiresAt: Date.now() + FLAG_CACHE_MS });
    }
    return enabled;
  } catch (error) {
    Sentry.captureException(error, { level: "warning", tags: { telemetry: "posthog_flag", flag } });
    return flagDefault(flag);
  } finally {
    clearTimeout(timer);
  }
}

export interface ErrorContext {
  service: TelemetryService;
  /** Short, searchable labels: merchant_id, store_id, device_id, job, step… No personal data. */
  tags?: Record<string, string | number | boolean | null | undefined>;
  extra?: Record<string, unknown>;
  level?: "fatal" | "error" | "warning";
}

/** Reports an error the code caught and handled (a failed CRM step, a POS push that gave up). */
export function captureServerError(error: unknown, context: ErrorContext): void {
  const tags: Record<string, string> = { service: context.service };
  for (const [key, value] of Object.entries(context.tags ?? {})) {
    if (value !== null && value !== undefined) tags[key] = String(value);
  }
  Sentry.captureException(error, { level: context.level ?? "error", tags, extra: context.extra });
}

/** Reports something worth a look that is not an exception (a photo left in storage). */
export function captureServerMessage(message: string, context: ErrorContext): void {
  const tags: Record<string, string> = { service: context.service };
  for (const [key, value] of Object.entries(context.tags ?? {})) {
    if (value !== null && value !== undefined) tags[key] = String(value);
  }
  Sentry.captureMessage(message, { level: context.level ?? "warning", tags, extra: context.extra });
}

/** Tests: collect events in memory instead of sending them, and pin flag values. */
export function recordTelemetry(overrides: Partial<Record<FeatureFlag, boolean>> = {}): RecordedEvent[] {
  recorder = [];
  flagOverrides = overrides;
  return recorder;
}

export function stopRecordingTelemetry(): void {
  recorder = null;
  flagOverrides = null;
}

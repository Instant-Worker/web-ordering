/*
 * Where Sentry and PostHog send data, from the environment (.env.example, docs/TELEMETRY.md). Every
 * value is optional: without a DSN or key the matching SDK is never started and every call becomes a
 * no-op, which is how development, CI and tests run.
 *
 * NEXT_PUBLIC_* values are inlined into browser bundles at build time, so they must be referenced
 * literally (not through a computed key) and set in the build environment.
 */

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

export interface SentrySettings {
  dsn: string;
  environment: string;
  release: string | undefined;
  tracesSampleRate: number;
}

export interface PostHogSettings {
  key: string;
  host: string;
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** A sample rate from 0 to 1; anything else falls back so a typo cannot turn tracing up to 100%. */
export function sampleRate(value: string | undefined, fallback: number): number {
  const parsed = Number(clean(value));
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : fallback;
}

function environmentName(explicit: string | undefined): string {
  return clean(explicit) ?? (process.env.NODE_ENV === "production" ? "production" : "development");
}

/** Sentry in the browser. */
export function browserSentrySettings(): SentrySettings | null {
  const dsn = clean(process.env.NEXT_PUBLIC_SENTRY_DSN);
  if (!dsn) return null;
  return {
    dsn,
    environment: environmentName(process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT),
    release: clean(process.env.NEXT_PUBLIC_SENTRY_RELEASE),
    tracesSampleRate: sampleRate(process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE, 0.1),
  };
}

/** Sentry on the server and edge runtimes. Falls back to the browser DSN so one value is enough. */
export function serverSentrySettings(env: NodeJS.ProcessEnv = process.env): SentrySettings | null {
  const dsn = clean(env.SENTRY_DSN) ?? clean(env.NEXT_PUBLIC_SENTRY_DSN);
  if (!dsn) return null;
  return {
    dsn,
    environment: environmentName(env.SENTRY_ENVIRONMENT ?? env.NEXT_PUBLIC_SENTRY_ENVIRONMENT),
    release: clean(env.SENTRY_RELEASE) ?? clean(env.NEXT_PUBLIC_SENTRY_RELEASE),
    tracesSampleRate: sampleRate(env.SENTRY_TRACES_SAMPLE_RATE, 0.1),
  };
}

/**
 * The `release` option for Sentry.init. Unset means no key at all: the SDK spreads our options over the
 * release the build plugin injected, so `release: undefined` would erase it and events would carry no
 * release to match the uploaded source maps against.
 */
export function releaseOption(release: string | undefined): { release?: string } {
  return release ? { release } : {};
}

/** PostHog in the browser. The project key is public by design; it can only send events. */
export function browserPostHogSettings(): PostHogSettings | null {
  const key = clean(process.env.NEXT_PUBLIC_POSTHOG_KEY);
  if (!key) return null;
  return { key, host: clean(process.env.NEXT_PUBLIC_POSTHOG_HOST) ?? DEFAULT_POSTHOG_HOST };
}

export interface ServerPostHogSettings extends PostHogSettings {
  /** Lets the server evaluate flags locally instead of asking PostHog on every check. Server-only. */
  secretKey: string | undefined;
}

export function serverPostHogSettings(env: NodeJS.ProcessEnv = process.env): ServerPostHogSettings | null {
  const key = clean(env.POSTHOG_KEY) ?? clean(env.NEXT_PUBLIC_POSTHOG_KEY);
  if (!key) return null;
  return {
    key,
    host: clean(env.POSTHOG_HOST) ?? clean(env.NEXT_PUBLIC_POSTHOG_HOST) ?? DEFAULT_POSTHOG_HOST,
    secretKey: clean(env.POSTHOG_SECRET_KEY),
  };
}

/**
 * What Sentry may collect around an error (its `dataCollection` option). Everything that can hold a
 * person's details or a credential is off: cookies, most headers, query strings (table QR tokens),
 * request and response bodies (passwords, customer names), bound SQL parameters, local variables in
 * stack frames, and AI prompts and answers (merchants' menu photos).
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: ["user-agent", "content-type", "accept-language"] }, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};

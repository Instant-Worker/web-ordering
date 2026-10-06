/*
 * What a failed Sentry source-map upload does to the build (next.config.ts, docs/TELEMETRY.md).
 *
 * The maps are deleted from the image whether or not the upload worked, so a build that carries on after
 * Sentry REFUSED the request ships code no stack trace can be read for, release after release: that must
 * fail the build. A network error, a 5xx, a timeout or a rate limit is Sentry's outage, not ours: failing
 * on it would stop the deploy of an unrelated change, so the build warns and ships without maps for that
 * one release. Anything else fails, as it would without a handler (invalid options, a failed map delete).
 */

const NETWORK_FAILURE = /network error|fetch failed|socket hang up|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH/i;

function statusOf(err: { status?: unknown; statusCode?: unknown; message?: unknown }): number | undefined {
  for (const value of [err.status, err.statusCode]) {
    const code = typeof value === "string" ? Number(value) : value;
    if (typeof code === "number" && Number.isInteger(code)) return code;
  }
  // sentry-cli reports only text, e.g. "Failed to create release: 401 Unauthorized". The status must be
  // followed by its reason phrase, so a port in "sentry.io:443" is never read as one.
  const match = typeof err.message === "string" ? /:\s*([1-5]\d\d) [A-Z]/.exec(err.message) : null;
  return match ? Number(match[1]) : undefined;
}

/** True only for failures that are Sentry's outage: 408, 429, 5xx, or the network not getting there. */
export function isTransientSentryError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const fields = err as { status?: unknown; statusCode?: unknown; message?: unknown };
  const code = statusOf(fields);
  if (code !== undefined) return code === 408 || code === 429 || code >= 500;
  return typeof fields.message === "string" && NETWORK_FAILURE.test(fields.message);
}

/** The build plugin's errorHandler: warn on a Sentry outage, throw on anything else. */
export function handleSourceMapUploadError(err: Error): void {
  if (!isTransientSentryError(err)) throw err;
  console.warn("[sentry] source-map upload failed; this release ships without maps:", err.message);
}

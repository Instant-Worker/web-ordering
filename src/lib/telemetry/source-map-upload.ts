/*
 * What a failed Sentry source-map upload does to the build (next.config.ts, docs/TELEMETRY.md).
 *
 * The maps are deleted from the image whether or not the upload worked, so a build that carries on after
 * a REJECTED token ships code no stack trace can be read for, release after release: that must fail the
 * build. A network error, a 5xx or a rate limit is Sentry's outage, not ours: failing on it would stop the
 * deploy of an unrelated change, so the build warns and ships without maps for that one release.
 */

/** True when Sentry refused the token (401/403), as opposed to being unreachable or failing itself. */
export function isRejectedSentryToken(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { status, statusCode, message } = err as { status?: unknown; statusCode?: unknown; message?: unknown };
  const code = typeof status === "number" ? status : typeof statusCode === "number" ? statusCode : undefined;
  if (code !== undefined) return code === 401 || code === 403;
  // sentry-cli reports only text, e.g. "Failed to create release: 401 Unauthorized".
  return typeof message === "string" && /\b(401|403)\b/.test(message);
}

/** The build plugin's errorHandler: throw on a rejected token, warn on anything else. */
export function handleSourceMapUploadError(err: Error): void {
  if (isRejectedSentryToken(err)) throw err;
  console.warn("[sentry] source-map upload failed; this release ships without maps:", err.message);
}

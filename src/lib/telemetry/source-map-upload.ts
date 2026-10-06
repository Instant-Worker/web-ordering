/*
 * What a failed Sentry source-map upload does to the build (next.config.ts, docs/TELEMETRY.md).
 *
 * The maps are deleted from the image whether or not the upload worked, so a build that carries on after
 * a REJECTED token ships code no stack trace can be read for, release after release: that must fail the
 * build. A network error, a 5xx or a rate limit is Sentry's outage, not ours: failing on it would stop the
 * deploy of an unrelated change, so the build warns and ships without maps for that one release.
 */

/**
 * True when Sentry refused the request itself: a 4xx such as 401 (bad token), 403 (missing scope) or
 * 400/422 (a release the token may not create). These do not fix themselves on the next deploy. 408 and
 * 429 are timing, and 5xx or no status at all (network error) are Sentry's outage.
 */
export function isRefusedBySentry(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { status, statusCode, message } = err as { status?: unknown; statusCode?: unknown; message?: unknown };
  let code = typeof status === "number" ? status : typeof statusCode === "number" ? statusCode : undefined;
  // sentry-cli reports only text, e.g. "Failed to create release: 401 Unauthorized".
  if (code === undefined && typeof message === "string") {
    const match = /:\s*([1-5]\d\d)\b/.exec(message);
    if (match) code = Number(match[1]);
  }
  return code !== undefined && code >= 400 && code < 500 && code !== 408 && code !== 429;
}

/** The build plugin's errorHandler: throw on a rejected token, warn on anything else. */
export function handleSourceMapUploadError(err: Error): void {
  if (isRefusedBySentry(err)) throw err;
  console.warn("[sentry] source-map upload failed; this release ships without maps:", err.message);
}

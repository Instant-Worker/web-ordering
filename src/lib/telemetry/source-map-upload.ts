/*
 * What a failed Sentry source-map upload does to the build (next.config.ts, docs/TELEMETRY.md).
 *
 * The maps are deleted from the image whether or not the upload worked, so a build that carries on after
 * Sentry REFUSED the request ships code no stack trace can be read for, release after release: that must
 * fail the build. A network error, a 5xx, a timeout or a rate limit is Sentry's outage, not ours: failing
 * on it would stop the deploy of an unrelated change, so the build warns and ships without maps for that
 * one release. Anything else fails, as it would without a handler (invalid options, a failed map delete).
 *
 * The build plugin talks to Sentry through the `sentry` SDK (node_modules/sentry), which fails in three
 * shapes, each pinned against the installed SDK in tests/telemetry.test.ts:
 * - a release call throws a SentryError whose text carries the status, "Failed to create release: 401
 *   Unauthorized", or "...: Network error" when no answer came back;
 * - the transport throws an ApiError with a numeric `status`, which is 0 when there was no HTTP answer
 *   at all ("Cannot connect to Sentry at ...", "TLS certificate error"), so 0 is not a status;
 * - a refused artifact bundle throws "Artifact bundle assembly failed" with a made-up 500: Sentry did
 *   answer, and said no.
 */

const NETWORK_FAILURE =
  /network error|cannot connect to sentry|tls certificate error|fetch failed|socket hang up|connect timeout|headers timeout|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_SOCKET/i;
const REFUSED_ASSEMBLY = /assembly failed/i;

function statusOf(err: { status?: unknown; statusCode?: unknown; message?: unknown }): number | undefined {
  for (const value of [err.status, err.statusCode]) {
    const code = typeof value === "string" ? Number(value) : value;
    // 0 means no HTTP answer came back; the message says why.
    if (typeof code === "number" && Number.isInteger(code) && code > 0) return code;
  }
  // A SentryError carries the status only in its text: "Failed to create release: 401 Unauthorized",
  // "Chunk upload failed: 503 ". Only a number right after "...failed...:" is read, so the port in
  // "sentry.io:443" or a number elsewhere in the message is never taken for one.
  const match = typeof err.message === "string" ? /\bfailed\b[^:]*:\s+([1-5]\d\d)\b/i.exec(err.message) : null;
  return match ? Number(match[1]) : undefined;
}

/** True only for failures that are Sentry's outage: 408, 429, 5xx, or the network not getting there. */
export function isTransientSentryError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const fields = err as { status?: unknown; statusCode?: unknown; message?: unknown };
  const message = typeof fields.message === "string" ? fields.message : "";
  if (REFUSED_ASSEMBLY.test(message)) return false;
  // No answer came back, whatever status a wrapper stamped on the error.
  if (NETWORK_FAILURE.test(message)) return true;
  const code = statusOf(fields);
  return code === 408 || code === 429 || (code !== undefined && code >= 500);
}

/** The build plugin's errorHandler: warn on a Sentry outage, throw on anything else. */
export function handleSourceMapUploadError(err: Error): void {
  if (!isTransientSentryError(err)) throw err;
  console.warn("[sentry] source-map upload failed; this release ships without maps:", err.message);
}

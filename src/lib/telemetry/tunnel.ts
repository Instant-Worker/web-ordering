/*
 * Browser errors reach Sentry through /monitoring on our own domain, so ad blockers on guests' phones
 * do not drop them. The route forwards an envelope only when its header names our own DSN; anything
 * else is refused, so the endpoint cannot relay events into another Sentry project.
 */

export const TUNNEL_PATH = "/monitoring";
/** Sentry's own limit for an envelope is larger; browser error events are far below this. */
export const TUNNEL_MAX_BYTES = 1_000_000;

export interface SentryTarget {
  host: string;
  projectId: string;
}

/** Host and project of a DSN such as https://key@o123.ingest.us.sentry.io/456, or null when it is not one. */
export function sentryTarget(dsn: string | undefined | null): SentryTarget | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+|\/+$/g, "");
    if (url.protocol !== "https:" || !/^\d+$/.test(projectId)) return null;
    return { host: url.host, projectId };
  } catch {
    return null;
  }
}

/**
 * Where to forward an envelope, or null when its header does not name the allowed DSN. The first
 * line of an envelope is JSON; browser SDKs put the DSN there when a tunnel is set.
 */
export function tunnelDestination(envelope: string, allowed: SentryTarget): string | null {
  const firstLine = envelope.slice(0, envelope.indexOf("\n") >= 0 ? envelope.indexOf("\n") : envelope.length);
  let header: unknown;
  try {
    header = JSON.parse(firstLine);
  } catch {
    return null;
  }
  const dsn = typeof header === "object" && header !== null ? (header as { dsn?: unknown }).dsn : undefined;
  const target = typeof dsn === "string" ? sentryTarget(dsn) : null;
  if (!target || target.host !== allowed.host || target.projectId !== allowed.projectId) return null;
  return `https://${allowed.host}/api/${allowed.projectId}/envelope/`;
}

/** The whole body, or null as soon as it grows past `max` bytes (the rest is never read). */
export async function readCapped(stream: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

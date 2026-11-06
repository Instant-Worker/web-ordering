// ESB: dihapus permanen nanti
import "server-only";
import { isIPv4, isIPv6 } from "node:net";
import { EsbPosAdapter } from "./esb/adapter";
import { FixtureEsbTransport } from "./esb/fixture-transport";
import { DEFAULT_HTTP_CONFIG, HttpEsbTransport, type EsbHttpConfig } from "./esb/http-transport";
import type { PosAdapter, PosCapabilities } from "./types";

/*
 * Picks the adapter for one POS integration (`integrations` row) from its provider and config.
 *
 * A live integration needs, in `integrations.config`:
 *   { "mode": "live", "base_url": "https://..." }
 * and optionally (all ASSUMPTIONS until ESB's OMS documentation arrives):
 *   "auth_header" (default "Authorization"), "auth_scheme" (default "Bearer"),
 *   "idempotency_header" (default "Idempotency-Key"), "timeout_ms" (default 30000, 1000 to 50000).
 * The token is not stored in the database: `integrations.credentials_ref` names the environment
 * variable that holds it, as `env:ESB_<NAME>`. Only `ESB_` variables can be named, so a row cannot
 * send another service's secret (a Midtrans key, the database URL) to the POS host.
 *
 * With no mode, or "fixture", it runs against the fixture transport, so no request leaves Servana
 * for a host nobody configured. A fixture push still marks the order `sent_to_pos`; its POS order id
 * starts with "FIXTURE-" so it is not mistaken for a real one. Any other mode ("Live", true, "prod")
 * is an error, and so is a row that asks for "live" but lacks the base URL or token: never a quiet
 * fall back to the fixture, which would report orders as sent that ESB never received.
 *
 * Both modes accept "price_channel": the channel whose store prices the menu push carries (default
 * "dine_in"; ESB is assumed to keep one price per branch item, see menu-jobs.ts).
 */

export interface PosIntegrationRow {
  id: string;
  provider_code: string;
  config: unknown;
  credentials_ref: string | null;
  /** `integration_providers.capabilities`. */
  capabilities: unknown;
}

export type PosMode = "live" | "fixture";

/** The integration is set up wrongly; its jobs are left queued until someone fixes it. */
export class PosConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PosConfigError";
  }
}

export interface PosTarget {
  mode: PosMode;
  /** Config keys that were ignored (posConfigWarnings). */
  warnings: string[];
  /** Builds a fresh adapter, one per job, so each job records only its own calls. */
  create(): PosAdapter;
}

const ENV_REF = /^env:(ESB_[A-Z0-9_]{1,64})$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const AUTH_SCHEME = /^[A-Za-z0-9-]{0,32}$/;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function capabilitiesOf(provider: unknown): PosCapabilities {
  const depth = record(provider).max_modifier_depth;
  return { maxModifierDepth: typeof depth === "number" && depth >= 1 ? depth : 1, supportsValidation: false };
}

function optionalString(config: Record<string, unknown>, key: string, pattern: RegExp, fallback: string): string {
  const value = config[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string" || !pattern.test(value)) throw new PosConfigError(`config.${key} is not valid`);
  return value;
}

/** Host names that reach this machine or the cloud provider's metadata service. */
const INTERNAL_NAMES = new Set(["localhost", "metadata.google.internal", "metadata"]);

/** 0.0.0.0/8, 10/8, 127/8, 169.254/16 (link-local, cloud metadata), 172.16/12, 192.168/16. */
function isInternalIPv4(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** The eight 16-bit groups of an IPv6 address (with any embedded IPv4 written as two groups). */
function ipv6Groups(address: string): number[] {
  let text = address;
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4[1].split(".").map(Number);
    text = `${text.slice(0, -v4[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.includes("::") ? text.split("::") : [text, null];
  const part = (s: string) => (s ? s.split(":").map((g) => parseInt(g, 16)) : []);
  const left = part(head);
  const right = tail === null ? [] : part(tail);
  return tail === null ? left : [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
}

/** ::, ::1, fe80::/10 (link-local), fc00::/7 (unique local), and an IPv4-mapped internal address. */
function isInternalIPv6(address: string): boolean {
  const g = ipv6Groups(address);
  if (g.slice(0, 7).every((x) => x === 0) && (g[7] === 0 || g[7] === 1)) return true;
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xfe00) === 0xfc00) return true;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return isInternalIPv4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`);
  }
  return false;
}

/**
 * Refuses a POS host on this machine, the private network or the metadata service, read from the
 * URL as Node normalises it (so 0x7f.0.0.1 and 2130706433 are already 127.0.0.1).
 * ASSUMPTION: the host's DNS answer is not checked; a public name that resolves to a private address
 * (DNS rebinding) is out of scope until ESB's host is known and can be allow-listed.
 */
function assertPublicHost(url: URL): void {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const internal =
    INTERNAL_NAMES.has(host) ||
    host.endsWith(".localhost") ||
    (isIPv4(host) && isInternalIPv4(host)) ||
    (isIPv6(host) && isInternalIPv6(host));
  if (internal) throw new PosConfigError("config.base_url must not point at a local, private or metadata address");
}

/** The base URL without a trailing slash; https only, with no credentials, query or fragment, on a public host. */
function baseUrlOf(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PosConfigError("config.base_url is not a URL");
  }
  if (url.protocol !== "https:") throw new PosConfigError("config.base_url must use https");
  if (url.username || url.password || url.search || url.hash) {
    throw new PosConfigError("config.base_url must not carry credentials, a query or a fragment");
  }
  assertPublicHost(url);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function esbHttpConfig(row: PosIntegrationRow, env: NodeJS.ProcessEnv): EsbHttpConfig {
  const config = record(row.config);
  if (typeof config.base_url !== "string" || !config.base_url) throw new PosConfigError("config.base_url is missing");
  const baseUrl = baseUrlOf(config.base_url);
  const ref = row.credentials_ref?.match(ENV_REF);
  if (!ref) throw new PosConfigError("credentials_ref must name an environment variable as env:ESB_<NAME>");
  const token = env[ref[1]];
  if (!token) throw new PosConfigError(`${ref[1]} is not set`);
  const timeout = config.timeout_ms ?? DEFAULT_HTTP_CONFIG.timeoutMs;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1_000 || timeout > 50_000) {
    throw new PosConfigError("config.timeout_ms must be a whole number from 1000 to 50000");
  }
  return {
    baseUrl,
    token,
    authHeader: optionalString(config, "auth_header", HEADER_NAME, DEFAULT_HTTP_CONFIG.authHeader),
    authScheme: optionalString(config, "auth_scheme", AUTH_SCHEME, DEFAULT_HTTP_CONFIG.authScheme),
    idempotencyHeader: optionalString(config, "idempotency_header", HEADER_NAME, DEFAULT_HTTP_CONFIG.idempotencyHeader),
    timeoutMs: timeout,
  };
}

/** Every key the factory reads from an integration's config. */
export const CONFIG_KEYS = ["mode", "base_url", "price_channel", "auth_header", "auth_scheme", "idempotency_header", "timeout_ms"] as const;

const squash = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Levenshtein distance, for spotting a misspelled config key. */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

/** The known key an unknown one looks like a misspelling of ("Mode", "mode_", "baseUrl"), or null. */
function nearMiss(key: string): string | null {
  const squashed = squash(key);
  return (
    CONFIG_KEYS.find((known) => {
      const target = squash(known);
      // Same letters in another case or spelling, one letter off, or a known key cut short or run on ("timeout").
      return target === squashed || editDistance(squashed, target) <= 1 || (squashed.length >= 4 && (target.startsWith(squashed) || squashed.startsWith(target)));
    }) ?? null
  );
}

/**
 * Keys in an integration's config that the factory does not read and that are not a misspelling of
 * one it does. They are ignored; the runner and Studio show them as a warning.
 */
export function ignoredConfigKeys(config: unknown): string[] {
  return Object.keys(record(config)).filter((key) => !(CONFIG_KEYS as readonly string[]).includes(key) && !nearMiss(key));
}

/** One warning per ignored config key, for the tick report. */
export const posConfigWarnings = (config: unknown): string[] =>
  ignoredConfigKeys(config).map((key) => `config key ${JSON.stringify(key)} is not used and was ignored`);

/**
 * Whether an integration's config asks for the live POS or the fixture. A config that is not an
 * object, a key that looks like a misspelled known key (it would silently change what runs), or a
 * mode other than "live" or "fixture" is a PosConfigError. Other unknown keys are ignored
 * (posConfigWarnings).
 */
export function posModeOf(config: unknown): PosMode {
  if (config !== null && config !== undefined && (typeof config !== "object" || Array.isArray(config))) {
    throw new PosConfigError("config must be an object");
  }
  for (const key of Object.keys(record(config))) {
    if ((CONFIG_KEYS as readonly string[]).includes(key)) continue;
    const known = nearMiss(key);
    if (known) throw new PosConfigError(`config key ${JSON.stringify(key)} looks like a misspelled ${JSON.stringify(known)}`);
  }
  const mode = record(config).mode;
  if (mode === undefined) return "fixture";
  if (mode === "live" || mode === "fixture") return mode;
  throw new PosConfigError(`config.mode must be "live" or "fixture", not ${JSON.stringify(mode)}`);
}

/**
 * Channels whose store prices a POS menu can carry: the store's own channels (OWN_CHANNELS in
 * src/server/stores/config.ts, the only ones a store can switch on; a guard test keeps them equal).
 */
export const PRICE_CHANNELS = ["dine_in", "takeaway"] as const;

export const DEFAULT_PRICE_CHANNEL = "dine_in";

/** The channel whose store prices the POS menu carries: `config.price_channel`, else dine-in. */
export function posPriceChannelOf(config: unknown): string {
  const channel = record(config).price_channel;
  if (channel === undefined) return DEFAULT_PRICE_CHANNEL;
  if (typeof channel !== "string" || !(PRICE_CHANNELS as readonly string[]).includes(channel)) {
    throw new PosConfigError(`config.price_channel must be one of ${PRICE_CHANNELS.join(", ")}`);
  }
  return channel;
}

/**
 * The adapter target for an integration. Throws PosConfigError when the mode or price channel is
 * not valid, a live integration is missing something, or the provider has no adapter.
 */
export function posTargetFor(row: PosIntegrationRow, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): PosTarget {
  if (row.provider_code !== "esb") throw new PosConfigError(`no POS adapter for provider ${row.provider_code}`);
  const capabilities = capabilitiesOf(row.capabilities);
  const mode = posModeOf(row.config);
  // Checked here so the runner holds the integration's jobs; the menu job reads it again when it runs.
  posPriceChannelOf(row.config);
  if (mode === "fixture") {
    return { mode, warnings: posConfigWarnings(row.config), create: () => new EsbPosAdapter(new FixtureEsbTransport({ idPrefix: "FIXTURE-" }), capabilities) };
  }
  const http = esbHttpConfig(row, env);
  return { mode, warnings: posConfigWarnings(row.config), create: () => new EsbPosAdapter(new HttpEsbTransport(http, fetchImpl), capabilities) };
}

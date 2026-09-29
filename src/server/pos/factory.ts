import "server-only";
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

/** The base URL without a trailing slash; https only, with no credentials, query or fragment. */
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

/** Whether an integration's config asks for the live POS or the fixture. Anything else is a PosConfigError. */
export function posModeOf(config: unknown): PosMode {
  if (config !== null && config !== undefined && (typeof config !== "object" || Array.isArray(config))) {
    throw new PosConfigError("config must be an object");
  }
  const mode = record(config).mode;
  if (mode === undefined) return "fixture";
  if (mode === "live" || mode === "fixture") return mode;
  throw new PosConfigError(`config.mode must be "live" or "fixture", not ${JSON.stringify(mode)}`);
}

/** Channel codes in the `channels` reference table (migration 0002); a guard test keeps them equal. */
export const CHANNEL_CODES = ["dine_in", "takeaway", "delivery", "grabfood", "gofood", "shopeefood"] as const;

export const DEFAULT_PRICE_CHANNEL = "dine_in";

/** The channel whose store prices the POS menu carries: `config.price_channel`, else dine-in. */
export function posPriceChannelOf(config: unknown): string {
  const channel = record(config).price_channel;
  if (channel === undefined) return DEFAULT_PRICE_CHANNEL;
  if (typeof channel !== "string" || !(CHANNEL_CODES as readonly string[]).includes(channel)) {
    throw new PosConfigError(`config.price_channel must be one of ${CHANNEL_CODES.join(", ")}`);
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
    return { mode, create: () => new EsbPosAdapter(new FixtureEsbTransport({ idPrefix: "FIXTURE-" }), capabilities) };
  }
  const http = esbHttpConfig(row, env);
  return { mode, create: () => new EsbPosAdapter(new HttpEsbTransport(http, fetchImpl), capabilities) };
}

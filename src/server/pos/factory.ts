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
 * Any other mode (none, or "fixture") runs against the fixture transport, so no request leaves
 * Servana for a host nobody configured. A fixture push still marks the order `sent_to_pos`; its POS
 * order id starts with "FIXTURE-" so it is not mistaken for a real one. A row that asks for "live"
 * but lacks the base URL or token is an error, never a quiet fall back to the fixture: that would
 * report orders as sent that ESB never received.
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

/** Whether an integration's config asks for the live POS; the rest runs on the fixture. */
export function posModeOf(config: unknown): PosMode {
  return record(config).mode === "live" ? "live" : "fixture";
}

/**
 * The adapter target for an integration. Throws PosConfigError when a live integration is missing
 * something, or the provider has no adapter.
 */
export function posTargetFor(row: PosIntegrationRow, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): PosTarget {
  if (row.provider_code !== "esb") throw new PosConfigError(`no POS adapter for provider ${row.provider_code}`);
  const capabilities = capabilitiesOf(row.capabilities);
  if (posModeOf(row.config) === "fixture") {
    return { mode: "fixture", create: () => new EsbPosAdapter(new FixtureEsbTransport({ idPrefix: "FIXTURE-" }), capabilities) };
  }
  const http = esbHttpConfig(row, env);
  return { mode: "live", create: () => new EsbPosAdapter(new HttpEsbTransport(http, fetchImpl), capabilities) };
}

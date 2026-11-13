import type { AdapterRegistry, ProviderAdapter, ProviderConfig } from "./adapter.ts";
import type { Db } from "./db.ts";
import { ApiError } from "./errors.ts";
import type { DeliveryRequest } from "./outbound.ts";

export interface Deps {
  db: Db;
  adapters: AdapterRegistry;
  /** Pay's own clock. Tests move it. */
  now: () => Date;
  /** Sends one outgoing webhook. Tests replace it. */
  deliver: (req: DeliveryRequest) => Promise<{ status: number }>;
  /** Encrypts signing secrets at rest; without it subscriptions cannot be created. */
  secretsKey?: Buffer;
  /** The environment this deployment's gateway credentials belong to; a connected gateway is recorded with it. */
  gatewayEnvironment?: "sandbox" | "live";
}

export function adapterFor(deps: Deps, provider: string): ProviderAdapter {
  const adapter = deps.adapters[provider];
  if (!adapter) throw new ApiError(502, "provider_unavailable", `No adapter for ${provider}`);
  return adapter;
}

export function configOf(row: { environment: string; config: unknown }): ProviderConfig {
  return { environment: row.environment as ProviderConfig["environment"], config: (row.config ?? {}) as Record<string, unknown> };
}

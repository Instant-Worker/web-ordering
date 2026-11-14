import type { AdapterRegistry, ProviderAdapter, ProviderConfig } from "./adapter.ts";
import { CASHIER_PROVIDER, cashierAdapter } from "./adapters/cashier.ts";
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
  /** Which gateway environment this deployment serves; sandbox unless started with PAY_ENVIRONMENT=live. */
  mode?: "sandbox" | "live";
}

export function adapterFor(deps: Deps, provider: string): ProviderAdapter {
  const adapter = provider === CASHIER_PROVIDER ? cashierAdapter : deps.adapters[provider];
  if (!adapter) throw new ApiError(502, "provider_unavailable", `No adapter for ${provider}`);
  return adapter;
}

export function configOf(row: { environment: string; config: unknown }): ProviderConfig {
  return { environment: row.environment as ProviderConfig["environment"], config: (row.config ?? {}) as Record<string, unknown> };
}

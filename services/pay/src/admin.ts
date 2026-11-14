import type { Kysely, Selectable } from "kysely";
import { ProviderError, type ProviderAdapter } from "./adapter.ts";
import { assertMerchant, type AuthClaims } from "./auth.ts";
import type { DB, ProviderConfigs } from "./db-types.ts";
import { adapterFor, configOf, type Deps } from "./deps.ts";
import { gatewayHealth, noteGatewayRecovered } from "./health.ts";
import { ApiError } from "./errors.ts";
import { uuidv7 } from "./ids.ts";

/*
 * What a merchant sets up before it can take a payment (PRD section 12): its stores, a gateway, and the
 * methods that gateway may be used for. Gateway keys are not set here: each adapter reads them from
 * Pay's own environment, so nothing secret passes through this API. A deployment serves one environment (sandbox, or live when started with
 * PAY_ENVIRONMENT=live, ADR-112) and only connects that one.
 */

const TEST_AMOUNT = 10_000;
const TEST_EXPIRES_SECONDS = 600;
/** Each test is a real charge at the gateway (real money when live), so a merchant can start one only this often. */
const TEST_COOLDOWN_SECONDS = 30;

async function audit(deps: Deps, claims: AuthClaims, merchantId: string, action: string, objectType: string, objectId: string, detail: Record<string, unknown>, id = uuidv7(deps.now()), db: Kysely<DB> = deps.db) {
  await db.insertInto("audit_log").values({ audit_id: id, merchant_id: merchantId, actor: `client:${claims.sub}`, action, object_type: objectType, object_id: objectId, detail: JSON.stringify(detail), created_at: deps.now() }).execute();
}

async function requireMerchant(deps: Deps, claims: AuthClaims, merchantId: string) {
  assertMerchant(claims, merchantId);
  if (!(await deps.db.selectFrom("merchants").select("merchant_id").where("merchant_id", "=", merchantId).executeTakeFirst())) throw new ApiError(404, "merchant_not_found", "No such merchant");
}

function adapterOrThrow(deps: Deps, provider: string): ProviderAdapter {
  if (!deps.adapters[provider]) throw new ApiError(404, "provider_not_found", `Pay has no ${provider} gateway`);
  return adapterFor(deps, provider);
}

type ConfigRow = Selectable<ProviderConfigs>;

const modeOf = (deps: Deps) => deps.mode ?? "sandbox";

async function configRow(deps: Deps, merchantId: string, provider: string, environment = modeOf(deps)): Promise<ConfigRow | undefined> {
  return deps.db.selectFrom("provider_configs").selectAll().where("merchant_id", "=", merchantId).where("provider", "=", provider).where("environment", "=", environment).executeTakeFirst();
}

function gatewayMethods(deps: Deps, adapter: ProviderAdapter) {
  try {
    return adapter.capabilities({ environment: modeOf(deps), config: {} }).methods;
  } catch (error) {
    if (error instanceof ProviderError) return [];
    throw error;
  }
}

/** Stores, gateways and methods of one merchant, in one read for the Studio screen. */
export async function getSetup(deps: Deps, claims: AuthClaims, merchantId: string) {
  await requireMerchant(deps, claims, merchantId);
  const [stores, configs, methods] = await Promise.all([
    deps.db.selectFrom("stores").select(["store_id", "name"]).where("merchant_id", "=", merchantId).orderBy("name").orderBy("store_id").execute(),
    deps.db.selectFrom("provider_configs").selectAll().where("merchant_id", "=", merchantId).execute(),
    deps.db.selectFrom("enabled_methods").selectAll().where("merchant_id", "=", merchantId).execute(),
  ]);
  const gateways = await Promise.all(
    Object.entries(deps.adapters).map(async ([provider, adapter]) => {
      const config = configs.find((c) => c.provider === provider && c.environment === modeOf(deps));
      const health = config ? await gatewayHealth(deps, merchantId, config.provider_config_id) : { state: "ok" as const, since: null };
      // An episode can also end by time alone (the errors age out), with no charge accepted; reading it says so once.
      if (config && health.state === "ok") await noteGatewayRecovered(deps, merchantId, config.provider_config_id, provider).catch((e: unknown) => console.error("health", e instanceof Error ? e.message : "unknown"));
      return {
        provider,
        environment: modeOf(deps),
        status: config?.status ?? null,
        verified_at: config?.verified_at?.toISOString() ?? null,
        health: health.state,
        degraded_since: health.since,
        account_id: typeof (config?.config as { accountId?: unknown } | undefined)?.accountId === "string" ? (config!.config as { accountId: string }).accountId : null,
        supported_methods: gatewayMethods(deps, adapter).map((m) => ({ method: m.method, min_amount: m.minAmount ?? null, max_amount: m.maxAmount ?? null })),
        methods: methods
          .filter((m) => m.provider_config_id === config?.provider_config_id)
          .map((m) => ({ method: m.method, store_id: m.store_id, enabled: m.enabled, min_amount: m.min_amount, max_amount: m.max_amount })),
      };
    }),
  );
  return { stores, gateways };
}

/** Registers a store under its merchant, or renames it. Registering the same store twice changes nothing else. */
export async function putStore(deps: Deps, claims: AuthClaims, merchantId: string, storeId: string, name: string) {
  await requireMerchant(deps, claims, merchantId);
  const row = await deps.db
    .insertInto("stores")
    .values({ store_id: storeId, merchant_id: merchantId, name, created_at: deps.now() })
    .onConflict((oc) => oc.column("store_id").doUpdateSet({ name }).where("stores.merchant_id", "=", merchantId))
    .returning(["store_id", "name"])
    .executeTakeFirst();
  // The id belongs to another merchant: say so without saying whose.
  if (!row) throw new ApiError(409, "store_id_in_use", "That store id is registered under another merchant", "store_id");
  return row;
}

/** Makes the gateway ready for this merchant: a `draft` config until the sandbox test passes. */
export async function connectGateway(deps: Deps, claims: AuthClaims, merchantId: string, provider: string) {
  await requireMerchant(deps, claims, merchantId);
  adapterOrThrow(deps, provider);
  const now = deps.now();
  await deps.db.insertInto("provider_configs").values({ provider_config_id: uuidv7(now), merchant_id: merchantId, provider, environment: modeOf(deps), created_at: now }).onConflict((oc) => oc.columns(["merchant_id", "provider", "environment"]).doNothing()).execute();
  await audit(deps, claims, merchantId, "gateway.connected", "provider_config", provider, { environment: modeOf(deps) });
  return (await getSetup(deps, claims, merchantId)).gateways.find((g) => g.provider === provider)!;
}

/**
 * Sets the gateway account of this merchant (Singapay: the account that receives the money), or clears it so the
 * deployment's own account is used. The account is not a secret. A tested gateway is only tested for the account it
 * was tested with, so a changed account puts it back to `draft` until the test passes again.
 */
export async function putGatewayAccount(deps: Deps, claims: AuthClaims, merchantId: string, provider: string, accountId: string | null) {
  await requireMerchant(deps, claims, merchantId);
  adapterOrThrow(deps, provider);
  const config = await configRow(deps, merchantId, provider);
  if (!config) throw new ApiError(409, "gateway_not_connected", `Connect ${provider} first`);
  const current = (config.config as { accountId?: unknown } | null)?.accountId;
  if ((typeof current === "string" ? current : null) !== accountId) {
    const { accountId: _old, ...rest } = (config.config ?? {}) as Record<string, unknown>;
    const next = accountId === null ? rest : { ...rest, accountId };
    await deps.db.transaction().execute(async (trx) => {
      await trx.updateTable("provider_configs").set({ config: JSON.stringify(next), status: "draft", verified_at: null }).where("provider_config_id", "=", config.provider_config_id).execute();
      await audit(deps, claims, merchantId, "gateway.account_changed", "provider_config", provider, { environment: modeOf(deps), set: accountId !== null }, uuidv7(deps.now()), trx);
    });
  }
  return (await getSetup(deps, claims, merchantId)).gateways.find((g) => g.provider === provider)!;
}

export interface MethodInput {
  enabled: boolean;
  storeId: string | null;
  minAmount: number | null;
  maxAmount: number | null;
}

/** Turns a method on or off for the whole merchant or one store, and sets its amount limits. */
export async function putMethod(deps: Deps, claims: AuthClaims, merchantId: string, provider: string, method: string, input: MethodInput) {
  await requireMerchant(deps, claims, merchantId);
  const adapter = adapterOrThrow(deps, provider);
  const config = await configRow(deps, merchantId, provider);
  if (!config) throw new ApiError(409, "gateway_not_connected", `Connect ${provider} first`);
  if (!gatewayMethods(deps, adapter).some((m) => m.method === method)) throw new ApiError(422, "method_not_supported", `${provider} cannot do ${method}`, "method");
  if (input.storeId && !(await deps.db.selectFrom("stores").select("store_id").where("store_id", "=", input.storeId).where("merchant_id", "=", merchantId).executeTakeFirst())) throw new ApiError(422, "store_not_found", "No such store for this merchant", "store_id");
  const existing = await deps.db
    .selectFrom("enabled_methods")
    .select("enabled_method_id")
    .where("merchant_id", "=", merchantId)
    .where("provider_config_id", "=", config.provider_config_id)
    .where("method", "=", method)
    .where((eb) => (input.storeId ? eb("store_id", "=", input.storeId) : eb("store_id", "is", null)))
    .executeTakeFirst();
  const values = { enabled: input.enabled, min_amount: input.minAmount, max_amount: input.maxAmount };
  if (existing) await deps.db.updateTable("enabled_methods").set(values).where("enabled_method_id", "=", existing.enabled_method_id).execute();
  else await deps.db.insertInto("enabled_methods").values({ enabled_method_id: uuidv7(deps.now()), merchant_id: merchantId, store_id: input.storeId, provider_config_id: config.provider_config_id, method, ...values }).execute();
  await audit(deps, claims, merchantId, "method.set", "enabled_method", `${provider}:${method}`, { store_id: input.storeId, ...values });
  return { provider, method, store_id: input.storeId, ...values };
}

/** Removes the setting of one store for a method, so the store follows the merchant-wide setting again. */
export async function clearMethod(deps: Deps, claims: AuthClaims, merchantId: string, provider: string, method: string, storeId: string) {
  await requireMerchant(deps, claims, merchantId);
  adapterOrThrow(deps, provider);
  const config = await configRow(deps, merchantId, provider);
  if (!config) throw new ApiError(409, "gateway_not_connected", `Connect ${provider} first`);
  await deps.db.transaction().execute(async (trx) => {
    const removed = await trx.deleteFrom("enabled_methods").where("merchant_id", "=", merchantId).where("provider_config_id", "=", config.provider_config_id).where("method", "=", method).where("store_id", "=", storeId).executeTakeFirst();
    if (removed.numDeletedRows > 0n) await audit(deps, claims, merchantId, "method.cleared", "enabled_method", `${provider}:${method}`, { store_id: storeId }, uuidv7(deps.now()), trx);
  });
  return { provider, method, store_id: storeId, cleared: true };
}

/** Rp 10.000 charge at the gateway, outside any payment: it proves the keys and the webhook path work. */
export async function startGatewayTest(deps: Deps, claims: AuthClaims, merchantId: string, provider: string) {
  await requireMerchant(deps, claims, merchantId);
  const adapter = adapterOrThrow(deps, provider);
  const config = await configRow(deps, merchantId, provider);
  if (!config) throw new ApiError(409, "gateway_not_connected", `Connect ${provider} first`);
  const cfg = configOf(config);
  const method = gatewayMethods(deps, adapter)[0]?.method;
  if (!method) throw new ApiError(422, "method_not_supported", `${provider} has no method to test`);
  const now = deps.now();
  const recent = await deps.db.selectFrom("audit_log").select("audit_id").where("merchant_id", "=", merchantId).where("action", "=", "gateway.test_started").where("created_at", ">", new Date(now.getTime() - TEST_COOLDOWN_SECONDS * 1000)).executeTakeFirst();
  if (recent) throw new ApiError(429, "test_too_soon", `Wait ${TEST_COOLDOWN_SECONDS} seconds between tests`);
  const testId = uuidv7(now);
  const providerRef = `pay_test_${testId.replaceAll("-", "")}`;
  const expireAt = new Date(now.getTime() + TEST_EXPIRES_SECONDS * 1000);
  let charge;
  try {
    charge = await adapter.createCharge(cfg, { providerRef, method, amount: TEST_AMOUNT, expireAt, description: "Servana Pay test", metadata: {}, idempotencyKey: testId });
  } catch (error) {
    if (error instanceof ProviderError) throw new ApiError(502, "provider_unavailable", "The payment provider did not accept the test charge");
    throw error;
  }
  await audit(deps, claims, merchantId, "gateway.test_started", "gateway_test", testId, { provider, method, amount: TEST_AMOUNT, provider_ref: providerRef, provider_txn_id: charge.providerTxnId ?? null, expires_at: expireAt.toISOString() }, testId);
  return { test_id: testId, provider, method, amount: TEST_AMOUNT, instruction: charge.instruction, expires_at: expireAt.toISOString() };
}

type TestDetail = { provider: string; method: string; amount: number; provider_ref: string; provider_txn_id: string | null; expires_at: string };

/** Asks the gateway about a test charge; the first time it is paid in full, the sandbox config counts as tested. */
export async function checkGatewayTest(deps: Deps, claims: AuthClaims, merchantId: string, provider: string, testId: string) {
  await requireMerchant(deps, claims, merchantId);
  const adapter = adapterOrThrow(deps, provider);
  const started = await deps.db.selectFrom("audit_log").select("detail").where("merchant_id", "=", merchantId).where("action", "=", "gateway.test_started").where("object_id", "=", testId).executeTakeFirst();
  const detail = started?.detail as TestDetail | null | undefined;
  if (!detail || detail.provider !== provider) throw new ApiError(404, "test_not_found", "No such test");
  const config = await configRow(deps, merchantId, provider);
  if (!config) throw new ApiError(409, "gateway_not_connected", `Connect ${provider} first`);
  const expired = Date.parse(detail.expires_at) <= deps.now().getTime();
  let snapshot;
  try {
    snapshot = await adapter.getCharge(configOf(config), detail.provider_ref, { providerTxnId: detail.provider_txn_id });
  } catch (error) {
    if (error instanceof ProviderError) throw new ApiError(502, "provider_unavailable", "The payment provider did not answer");
    throw error;
  }
  const paid = snapshot.state === "paid" && snapshot.paidAmount === detail.amount;
  if (paid && config.status === "draft") {
    const moved = await deps.db.updateTable("provider_configs").set({ status: modeOf(deps) === "live" ? "active" : "sandbox_ok", verified_at: deps.now() }).where("provider_config_id", "=", config.provider_config_id).where("status", "=", "draft").executeTakeFirst();
    // Two tabs polling at once both get here; only the one that moved the status writes the audit line.
    if (moved.numUpdatedRows > 0n) await audit(deps, claims, merchantId, "gateway.test_passed", "gateway_test", testId, { provider });
  }
  const state = paid ? "paid" : snapshot.state === "paid" ? "wrong_amount" : expired && snapshot.state === "pending" ? "expired" : snapshot.state;
  return { test_id: testId, state, paid_amount: snapshot.paidAmount };
}

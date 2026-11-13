import { sql, type Kysely } from "kysely";
import type { DB } from "./db-types.ts";
import type { Deps } from "./deps.ts";
import { appendEvent } from "./events.ts";
import { uuidv7 } from "./ids.ts";

/*
 * Gateway health (PRD section 12, step 6). A charge the gateway did not accept leaves no attempt behind (the
 * transaction rolls back), so each one is written down as an audit row outside the transaction. A gateway is
 * degraded for a merchant after THRESHOLD such errors in WINDOW with no charge accepted since the last one;
 * it clears by itself when a charge goes through or the errors age out. No extra state is kept: it is read
 * from `audit_log` and `attempts`, so every Pay instance agrees.
 */
export const HEALTH_THRESHOLD = 3;
export const HEALTH_WINDOW_MS = 5 * 60_000;
const REFRESH_MS = 60_000;

/**
 * Errors of this gateway config inside the window and after its last accepted charge, oldest first. A refused
 * charge counts once. Failed status checks count once per attempt, so one stuck transaction asked again and again
 * does not make a gateway look down; `last` is when the latest row, counted or not, was written.
 */
async function recentErrors(deps: Deps, db: Kysely<DB>, merchantId: string, providerConfigId: string): Promise<{ counted: Date[]; last: Date | null }> {
  const since = new Date(deps.now().getTime() - HEALTH_WINDOW_MS);
  const lastCharge = await db.selectFrom("attempts").select("created_at").where("merchant_id", "=", merchantId).where("provider_config_id", "=", providerConfigId).orderBy("created_at", "desc").limit(1).executeTakeFirst();
  const from = lastCharge && lastCharge.created_at > since ? lastCharge.created_at : since;
  const rows = await db.selectFrom("audit_log").select(["created_at", sql<string | null>`detail->>'attempt_id'`.as("attempt_id")]).where("merchant_id", "=", merchantId).where("action", "=", "gateway.error").where("object_id", "=", providerConfigId).where("created_at", ">", from).orderBy("created_at").execute();
  const seen = new Set<string>();
  const counted = rows.filter((r) => {
    if (r.attempt_id === null) return true;
    if (seen.has(r.attempt_id)) return false;
    seen.add(r.attempt_id);
    return true;
  });
  return { counted: counted.map((r) => r.created_at), last: rows.at(-1)?.created_at ?? null };
}

export async function gatewayHealth(deps: Deps, merchantId: string, providerConfigId: string): Promise<{ state: "ok" | "degraded"; since: string | null }> {
  const { counted: errors } = await recentErrors(deps, deps.db, merchantId, providerConfigId);
  return errors.length >= HEALTH_THRESHOLD ? { state: "degraded", since: errors[HEALTH_THRESHOLD - 1]!.toISOString() } : { state: "ok", since: null };
}

/**
 * Writes one gateway error down. The error that takes the gateway from fewer than THRESHOLD errors to THRESHOLD or
 * more also emits `provider.degraded`: the state before the insert decides, not the count after it, so several
 * refusals arriving together still announce the episode exactly once. A lock per gateway config makes them take turns.
 */
export async function recordGatewayError(deps: Deps, merchantId: string, providerConfigId: string, provider: string, attemptId: string | null = null): Promise<void> {
  const now = deps.now();
  await deps.db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`gateway-health:${providerConfigId}`}, 0))`.execute(trx);
    const { counted, last } = await recentErrors(deps, trx, merchantId, providerConfigId);
    const before = counted.length;
    // Once degraded, one row a minute keeps the episode going without growing the table for the whole outage.
    if (before >= HEALTH_THRESHOLD && last && now.getTime() - last.getTime() < REFRESH_MS) return;
    await trx.insertInto("audit_log").values({ audit_id: uuidv7(now), merchant_id: merchantId, actor: "system", action: "gateway.error", object_type: "provider_config", object_id: providerConfigId, detail: JSON.stringify(attemptId ? { provider, attempt_id: attemptId } : { provider }), created_at: now }).execute();
    // A repeat for an attempt already counted does not move the count, so read it again.
    const after = (await recentErrors(deps, trx, merchantId, providerConfigId)).counted.length;
    if (before >= HEALTH_THRESHOLD || after < HEALTH_THRESHOLD) return;
    await appendEvent(trx, { merchantId, paymentId: null, type: "provider.degraded", paymentVersion: null, livemode: deps.mode === "live", data: { provider, provider_config_id: providerConfigId, errors: HEALTH_THRESHOLD, window_seconds: HEALTH_WINDOW_MS / 1000 }, now });
  });
}

/**
 * After a charge was accepted, or when the setup is read and the gateway is healthy again (errors aged out): if the last health event of this gateway config says degraded and it is healthy
 * now, say `provider.recovered` once. The last event decides, under the same lock as the errors, so two accepted
 * charges at once still say it once.
 */
export async function noteGatewayRecovered(deps: Deps, merchantId: string, providerConfigId: string, provider: string): Promise<void> {
  const now = deps.now();
  const lastHealthEvent = (db: Kysely<DB>) =>
    db
      .selectFrom("events")
      .select("type")
      .where("merchant_id", "=", merchantId)
      .where("type", "in", ["provider.degraded", "provider.recovered"])
      .where(sql<boolean>`data->>'provider_config_id' = ${providerConfigId}`)
      .orderBy("seq", "desc")
      .limit(1)
      .executeTakeFirst();
  // Most calls find nothing to recover from; that look needs no lock.
  if ((await lastHealthEvent(deps.db))?.type !== "provider.degraded") return;
  await deps.db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`gateway-health:${providerConfigId}`}, 0))`.execute(trx);
    if ((await lastHealthEvent(trx))?.type !== "provider.degraded") return;
    if ((await recentErrors(deps, trx, merchantId, providerConfigId)).counted.length >= HEALTH_THRESHOLD) return;
    await appendEvent(trx, { merchantId, paymentId: null, type: "provider.recovered", paymentVersion: null, livemode: deps.mode === "live", data: { provider, provider_config_id: providerConfigId }, now });
  });
}

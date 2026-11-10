import type { Transaction } from "kysely";
import { ProviderError, type ProviderCapabilities } from "./adapter.ts";
import type { DB } from "./db-types.ts";
import { adapterFor, configOf, type Deps } from "./deps.ts";
import { ApiError } from "./errors.ts";
import { appendEvent } from "./events.ts";
import { uuidv7 } from "./ids.ts";
import { idempotent } from "./idempotency.ts";
import { assertPaymentMove, type PaymentStatus } from "./state.ts";
import { eventData, refundView } from "./view.ts";
import { assertMerchant, type AuthClaims } from "./auth.ts";

/**
 * `provider` when the gateway can do this refund through its API, `manual` when it cannot (the method
 * has no refund, or the amount needs a partial refund it does not do). A manual refund is still
 * recorded: Pay never refuses to write down money that must go back (section 10).
 */
export function planRefund(caps: ProviderCapabilities, hasRefund: boolean, method: string, amount: number, paidAmount: number): "provider" | "manual" {
  if (!hasRefund || caps.refund.unsupportedMethods.includes(method)) return "manual";
  return amount < paidAmount ? (caps.refund.partial ? "provider" : "manual") : caps.refund.full ? "provider" : "manual";
}

/** Inserts a refund row for money taken through `attempt`. Used by the auto-refund and by `createRefund`. */
export async function insertRefund(
  deps: Deps,
  trx: Transaction<DB>,
  r: { paymentId: string; merchantId: string; attemptId: string; amount: number; paidAmount: number; reason: string; automatic: boolean; idempotencyKey: string; requestedBy: string },
) {
  const attempt = await trx.selectFrom("attempts").selectAll().where("attempt_id", "=", r.attemptId).executeTakeFirstOrThrow();
  const cfg = attempt.provider_config_id ? await trx.selectFrom("provider_configs").selectAll().where("provider_config_id", "=", attempt.provider_config_id).executeTakeFirst() : undefined;
  const adapter = adapterFor(deps, attempt.provider);
  const mode = planRefund(adapter.capabilities(configOf(cfg ?? { environment: "sandbox", config: {} })), Boolean(adapter.refund), attempt.method, r.amount, r.paidAmount);
  return trx
    .insertInto("refunds")
    .values({
      refund_id: uuidv7(deps.now()),
      payment_id: r.paymentId,
      attempt_id: r.attemptId,
      merchant_id: r.merchantId,
      amount: r.amount,
      reason: r.reason,
      automatic: r.automatic,
      status: mode === "manual" ? "pending_manual" : "pending",
      mode,
      idempotency_key: r.idempotencyKey,
      requested_by: r.requestedBy,
      created_at: deps.now(),
      updated_at: deps.now(),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function createRefund(deps: Deps, claims: AuthClaims, paymentId: string, key: string, input: { amount?: number; reason: string }) {
  const answer = await idempotent(deps, claims.sub, key, { route: `refund:${paymentId}`, body: input }, async (trx) => {
    const payment = await trx.selectFrom("payments").selectAll().where("payment_id", "=", paymentId).forUpdate().executeTakeFirst();
    if (!payment || !claims.merchants.includes(payment.merchant_id)) throw new ApiError(404, "payment_not_found", "No such payment");
    if (payment.status !== "paid" && payment.status !== "partially_refunded") throw new ApiError(409, "payment_not_refundable", `A ${payment.status} payment cannot be refunded`);
    const attempt = await trx.selectFrom("attempts").selectAll().where("payment_id", "=", paymentId).where("status", "=", "succeeded").executeTakeFirstOrThrow();
    // The cap is what the gateway took (an overpayment can go back), not the amount billed.
    const paid = attempt.paid_amount ?? payment.amount;
    const used = await trx
      .selectFrom("refunds")
      .select((eb) => eb.fn.coalesce(eb.fn.sum<number>("amount"), eb.lit(0)).as("total"))
      .where("payment_id", "=", paymentId)
      .where("status", "in", ["pending", "succeeded", "pending_manual"])
      .executeTakeFirstOrThrow();
    const remaining = paid - Number(used.total);
    const amount = input.amount ?? remaining;
    if (amount < 1 || amount > remaining) throw new ApiError(422, "refund_exceeds_paid", `At most ${remaining} can still be refunded`, "amount");
    const refund = await insertRefund(deps, trx, {
      paymentId,
      merchantId: payment.merchant_id,
      attemptId: attempt.attempt_id,
      amount,
      paidAmount: paid,
      reason: input.reason,
      automatic: false,
      idempotencyKey: key,
      requestedBy: `client:${claims.sub}`,
    });
    await appendEvent(trx, { merchantId: payment.merchant_id, paymentId, type: "refund.created", paymentVersion: payment.version, livemode: payment.livemode, now: deps.now(), data: eventData(payment, { refund_id: refund.refund_id, refund_amount: amount, refund_status: refund.status, reason: input.reason }) });
    return { status: 201, body: refundView(refund) };
  });
  if (answer.status === 201 && (answer.body as { mode: string }).mode === "provider") await executeRefund(deps, (answer.body as { refund_id: string }).refund_id);
  const refund = await deps.db.selectFrom("refunds").selectAll().where("refund_id", "=", (answer.body as { refund_id: string }).refund_id).executeTakeFirstOrThrow();
  return { status: answer.status, body: refundView(refund) };
}

export async function listRefunds(deps: Deps, claims: AuthClaims, paymentId: string) {
  const payment = await deps.db.selectFrom("payments").select("merchant_id").where("payment_id", "=", paymentId).executeTakeFirst();
  if (!payment) throw new ApiError(404, "payment_not_found", "No such payment");
  assertMerchant(claims, payment.merchant_id);
  const rows = await deps.db.selectFrom("refunds").selectAll().where("payment_id", "=", paymentId).orderBy("refund_id").execute();
  return { data: rows.map(refundView) };
}

/**
 * Asks the gateway to make a `pending` provider refund. Safe to call again: the gateway gets our
 * refund id as the idempotency key, so a repeat asks for the same refund, never a second one. A gateway
 * that cannot be reached leaves the refund `pending` for the sweeper; one that refuses it makes it a
 * manual refund for staff. Returns the refund's status afterwards.
 */
export async function executeRefund(deps: Deps, refundId: string, source: "webhook" | "status_check" = "status_check"): Promise<string> {
  const refund = await deps.db.selectFrom("refunds").selectAll().where("refund_id", "=", refundId).executeTakeFirstOrThrow();
  if (refund.status !== "pending" || refund.mode !== "provider" || !refund.attempt_id) return refund.status;
  const attempt = await deps.db.selectFrom("attempts").selectAll().where("attempt_id", "=", refund.attempt_id).executeTakeFirstOrThrow();
  const cfg = attempt.provider_config_id ? await deps.db.selectFrom("provider_configs").selectAll().where("provider_config_id", "=", attempt.provider_config_id).executeTakeFirst() : undefined;
  const adapter = adapterFor(deps, attempt.provider);
  let outcome: "succeeded" | "pending" | "refused";
  let providerRef: string | null = null;
  let failure: string | null = null;
  try {
    const result = await adapter.refund!(configOf(cfg ?? { environment: "sandbox", config: {} }), { providerRef: attempt.provider_ref, amount: refund.amount, reason: refund.reason, idempotencyKey: refund.refund_id });
    ({ outcome, providerRefundRef: providerRef } = result);
    failure = result.message;
  } catch (error) {
    if (error instanceof ProviderError && error.retryable) return "pending";
    outcome = "refused";
    failure = error instanceof ProviderError ? error.message : "refund_error";
  }
  if (outcome === "pending") {
    await deps.db.updateTable("refunds").set({ provider_refund_ref: providerRef, updated_at: deps.now() }).where("refund_id", "=", refundId).execute();
    return "pending";
  }
  return deps.db.transaction().execute(async (trx) => {
    const payment = await trx.selectFrom("payments").selectAll().where("payment_id", "=", refund.payment_id).forUpdate().executeTakeFirstOrThrow();
    const status = outcome === "succeeded" ? "succeeded" : "pending_manual";
    const moved = await trx.updateTable("refunds").set({ status, provider_refund_ref: providerRef, failure_code: outcome === "refused" ? (failure ?? "refused") : null, updated_at: deps.now() }).where("refund_id", "=", refundId).where("status", "=", "pending").executeTakeFirst();
    // Another caller finished this refund first: it wrote the ledger entry and the event, so this one writes nothing.
    if (moved.numUpdatedRows === 0n) return (await trx.selectFrom("refunds").select("status").where("refund_id", "=", refundId).executeTakeFirstOrThrow()).status;
    if (outcome !== "succeeded") return status;
    await trx.insertInto("ledger_entries").values({ ledger_entry_id: uuidv7(deps.now()), merchant_id: refund.merchant_id, payment_id: refund.payment_id, entry_type: "refund", amount: -refund.amount, source, ref: providerRef, created_at: deps.now() }).execute();
    let current = payment;
    // A refund of a still-paid payment moves it to (partially) refunded; an auto-refund of a cancelled payment leaves it cancelled.
    // A refund of a second, duplicate payment (its attempt never succeeded) leaves the payment as it is.
    const paidAttempt = await trx.selectFrom("attempts").select(["status", "paid_amount"]).where("attempt_id", "=", refund.attempt_id!).executeTakeFirstOrThrow();
    if (paidAttempt.status === "succeeded" && (payment.status === "paid" || payment.status === "partially_refunded")) {
      const done = await trx.selectFrom("refunds").select((eb) => eb.fn.sum<number>("amount").as("total")).where("payment_id", "=", payment.payment_id).where("status", "=", "succeeded").executeTakeFirstOrThrow();
      const to: PaymentStatus = Number(done.total) >= (paidAttempt.paid_amount ?? payment.amount) ? "refunded" : "partially_refunded";
      assertPaymentMove(payment.status as PaymentStatus, to);
      current = await trx.updateTable("payments").set({ status: to, version: payment.version + 1, updated_at: deps.now() }).where("payment_id", "=", payment.payment_id).returningAll().executeTakeFirstOrThrow();
    }
    await appendEvent(trx, { merchantId: payment.merchant_id, paymentId: payment.payment_id, type: "refund.succeeded", paymentVersion: current.version, livemode: payment.livemode, now: deps.now(), data: eventData(current, { refund_id: refundId, refund_amount: refund.amount, reason: refund.reason }) });
    return status;
  });
}

/** Retries provider refunds that stayed `pending` because the gateway did not answer. Run by the worker. */
export async function retryPendingRefunds(deps: Deps, olderThanMs = 30_000, limit = 50): Promise<number> {
  const cutoff = new Date(deps.now().getTime() - olderThanMs);
  const rows = await deps.db.selectFrom("refunds").select("refund_id").where("status", "=", "pending").where("mode", "=", "provider").where("updated_at", "<=", cutoff).orderBy("created_at").limit(limit).execute();
  for (const r of rows) await executeRefund(deps, r.refund_id);
  return rows.length;
}

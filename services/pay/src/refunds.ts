import { sql, type Selectable, type Transaction } from "kysely";
import { ProviderError, type ProviderCapabilities } from "./adapter.ts";
import type { DB, Payments, Refunds } from "./db-types.ts";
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
 * The refunds of one merchant, oldest first (or newest first with `order: "desc"`), for a staff screen (the manual refund queue is `status=pending_manual`).
 * Each carries the payment it belongs to, so the screen needs no second call.
 */
export async function listMerchantRefunds(deps: Deps, claims: AuthClaims, q: { merchantId: string; status?: string; mode?: string; order?: "asc" | "desc"; cursor?: string; limit: number }) {
  assertMerchant(claims, q.merchantId);
  const desc = q.order === "desc";
  let query = deps.db
    .selectFrom("refunds as r")
    .innerJoin("payments as p", "p.payment_id", "r.payment_id")
    .leftJoin("attempts as a", "a.attempt_id", "r.attempt_id")
    .select(["r.refund_id", "r.payment_id", "r.amount", "r.status", "r.automatic", "r.reason", "r.mode", "r.created_at", "p.reference", "p.method", "p.store_id", "p.amount as payment_amount", "a.paid_amount"])
    .where("r.merchant_id", "=", q.merchantId);
  if (q.status) query = query.where("r.status", "=", q.status);
  if (q.mode) query = query.where("r.mode", "=", q.mode);
  if (q.cursor) {
    const parts = Buffer.from(q.cursor, "base64url").toString().split("|");
    // `d|time|id` belongs to a newest-first listing, `time|id` to an oldest-first one; the other kind is refused.
    const [at, id] = desc ? (parts[0] === "d" && parts.length === 3 ? parts.slice(1) : []) : parts.length === 2 ? parts : [];
    if (!at || !id || Number.isNaN(Date.parse(at))) throw new ApiError(400, "invalid_cursor", "Bad cursor", "cursor");
    query = query.where(desc ? sql<boolean>`(r.created_at, r.refund_id) < (${new Date(at)}, ${id})` : sql<boolean>`(r.created_at, r.refund_id) > (${new Date(at)}, ${id})`);
  }
  const dir = desc ? "desc" : "asc";
  const rows = await query.orderBy("r.created_at", dir).orderBy("r.refund_id", dir).limit(q.limit + 1).execute();
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  // Who completed a manual refund, when, and the note, from the audit log (the refund row keeps only its status).
  const doneIds = page.filter((r) => r.status === "succeeded" && r.mode === "manual").map((r) => r.refund_id);
  const done = doneIds.length
    ? await deps.db.selectFrom("audit_log").select(["object_id", "created_at", "detail"]).where("merchant_id", "=", q.merchantId).where("action", "=", "refund.manual_completed").where("object_id", "in", doneIds).orderBy("created_at").execute()
    : [];
  const completion = (id: string) => {
    const row = done.find((d) => d.object_id === id);
    if (!row) return null;
    const detail = (typeof row.detail === "string" ? JSON.parse(row.detail) : (row.detail ?? {})) as { note?: string; actor_name?: string };
    return { at: row.created_at.toISOString(), by: detail.actor_name ?? null, note: detail.note || null };
  };
  return {
    data: page.map((r) => ({
      refund_id: r.refund_id,
      payment_id: r.payment_id,
      amount: r.amount,
      status: r.status,
      automatic: r.automatic,
      reason: r.reason,
      mode: r.mode,
      created_at: r.created_at.toISOString(),
      // `amount` is what was billed; `paid_amount` is what the gateway took, the cap of a refund.
      payment: { reference: r.reference, method: r.method, store_id: r.store_id, amount: r.payment_amount, paid_amount: r.paid_amount ?? r.payment_amount },
      completed: completion(r.refund_id),
    })),
    next_cursor: rows.length > q.limit && last ? Buffer.from(`${desc ? "d|" : ""}${last.created_at.toISOString()}|${last.refund_id}`).toString("base64url") : null,
  };
}

type RefundRow = Selectable<Refunds>;
type PaymentRow = Selectable<Payments>;

/**
 * Writes what a refund that has just become `succeeded` changes: the ledger entry, the payment's move to
 * (partially) refunded, and the event. Shared by a gateway refund and a manual one, inside the caller's transaction.
 */
async function settleSucceeded(deps: Deps, trx: Transaction<DB>, refund: RefundRow, payment: PaymentRow, ref: string | null, source: "webhook" | "status_check" | "manual") {
    await trx.insertInto("ledger_entries").values({ ledger_entry_id: uuidv7(deps.now()), merchant_id: refund.merchant_id, payment_id: refund.payment_id, entry_type: "refund", amount: -refund.amount, source, ref, created_at: deps.now() }).execute();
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
    await appendEvent(trx, { merchantId: payment.merchant_id, paymentId: payment.payment_id, type: "refund.succeeded", paymentVersion: current.version, livemode: payment.livemode, now: deps.now(), data: eventData(current, { refund_id: refund.refund_id, refund_amount: refund.amount, reason: refund.reason }) });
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
    const result = await adapter.refund!(configOf(cfg ?? { environment: "sandbox", config: {} }), { providerRef: attempt.provider_ref, providerTxnId: attempt.provider_txn_id, amount: refund.amount, reason: refund.reason, idempotencyKey: refund.refund_id });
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
    await settleSucceeded(deps, trx, refund, payment, providerRef, source);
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

/**
 * Staff has returned the money at the gateway's dashboard and says so (section 10, rule 4). Only a
 * `pending_manual` refund can be completed; repeating the call on a refund already completed this way
 * answers with it unchanged. Who and when go to the audit log with the note.
 */
export async function completeManualRefund(deps: Deps, claims: AuthClaims, refundId: string, note: string, actorName: string | null = null) {
  const row = await deps.db.selectFrom("refunds").selectAll().where("refund_id", "=", refundId).executeTakeFirst();
  if (!row || !claims.merchants.includes(row.merchant_id)) throw new ApiError(404, "refund_not_found", "No such refund");
  const done = await deps.db.transaction().execute(async (trx) => {
    const payment = await trx.selectFrom("payments").selectAll().where("payment_id", "=", row.payment_id).forUpdate().executeTakeFirstOrThrow();
    const refund = await trx.selectFrom("refunds").selectAll().where("refund_id", "=", refundId).forUpdate().executeTakeFirstOrThrow();
    if (refund.status === "succeeded" && refund.mode === "manual") return refund;
    if (refund.status !== "pending_manual") throw new ApiError(409, "refund_not_manual", `A ${refund.status} refund cannot be completed by hand`);
    const updated = await trx.updateTable("refunds").set({ status: "succeeded", updated_at: deps.now() }).where("refund_id", "=", refundId).returningAll().executeTakeFirstOrThrow();
    await settleSucceeded(deps, trx, updated, payment, `manual:${refundId}`, "manual");
    await trx.insertInto("audit_log").values({ audit_id: uuidv7(deps.now()), merchant_id: refund.merchant_id, actor: `client:${claims.sub}`, action: "refund.manual_completed", object_type: "refund", object_id: refundId, detail: JSON.stringify({ note, amount: refund.amount, actor_name: actorName }), created_at: deps.now() }).execute();
    return updated;
  });
  return refundView(done);
}

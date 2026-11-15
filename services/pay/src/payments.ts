import { createHash } from "node:crypto";
import type { Selectable, Transaction } from "kysely";
import { sql } from "kysely";
import { CardDeclinedError, ProviderError, type CardInput } from "./adapter.ts";
import { CASHIER_PROVIDER } from "./adapters/cashier.ts";
import { assertMerchant, type AuthClaims } from "./auth.ts";
import type { DB, Payments } from "./db-types.ts";
import { adapterFor, configOf, type Deps } from "./deps.ts";
import { ApiError } from "./errors.ts";
import { appendEvent, type EventType } from "./events.ts";
import { noteGatewayRecovered, recordGatewayError } from "./health.ts";
import { uuidv7 } from "./ids.ts";
import { idempotent } from "./idempotency.ts";
import { executeRefund, insertRefund } from "./refunds.ts";
import { assertAttemptMove, assertPaymentMove, canMoveAttempt, decideConfirmation, type AttemptStatus, type CancelReason, type PaymentStatus } from "./state.ts";
import { eventData, paymentView, reasonOf } from "./view.ts";

type PaymentRow = Selectable<Payments>;
const DEFAULT_EXPIRES_IN = 900;
/** The cashier needs no gateway setup: every store can take it. It is live exactly when the deployment is live. */
function cashierTarget(deps: Deps) {
  return { store_id: null, enabled: true, priority: 0, min_amount: null, max_amount: null, provider_config_id: null, provider: CASHIER_PROVIDER, environment: deps.mode ?? "sandbox", config: {} };
}

const OPEN: PaymentStatus[] = ["created", "pending", "failed"];

/** Moves a payment along the state machine, bumps its version, and returns the new row. */
async function movePayment(deps: Deps, trx: Transaction<DB>, p: PaymentRow, to: PaymentStatus, patch: Partial<Selectable<Payments>> = {}): Promise<PaymentRow> {
  assertPaymentMove(p.status as PaymentStatus, to);
  return trx.updateTable("payments").set({ ...patch, status: to, version: p.version + 1, updated_at: deps.now() }).where("payment_id", "=", p.payment_id).returningAll().executeTakeFirstOrThrow();
}

async function emit(deps: Deps, trx: Transaction<DB>, p: PaymentRow, type: EventType, extra: Record<string, unknown> = {}) {
  await appendEvent(trx, { merchantId: p.merchant_id, paymentId: p.payment_id, type, paymentVersion: p.version, livemode: p.livemode, now: deps.now(), data: eventData(p, extra) });
}

/** A uuid-shaped id derived from the client and its Idempotency-Key. */
function deterministicId(clientId: string, key: string): string {
  const h = createHash("sha256").update(`attempt:${clientId}:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface CreatePaymentInput {
  merchantId: string;
  storeId: string | null;
  reference: string;
  purpose: string;
  amount: number;
  method: string;
  expiresIn: number;
  description: string | null;
  metadata: Record<string, string>;
}

/** `card` is passed apart from `input` on purpose: `input` is hashed for the idempotency key and stored, the card must be neither. */
export async function createPayment(deps: Deps, claims: AuthClaims, key: string, input: CreatePaymentInput, card?: CardInput | false) {
  assertMerchant(claims, input.merchantId);
  const refused: { configId?: string; provider?: string } = {};
  const accepted: { configId?: string; provider?: string } = {};
  try {
    const result = await createPaymentOnce(deps, claims, key, input, card || undefined, (configId, provider) => Object.assign(refused, { configId, provider }), (configId, provider) => Object.assign(accepted, { configId, provider }));
    // A charge the gateway took ends a degraded episode; the health event is written once the payment is committed.
    if (accepted.configId && accepted.provider) await noteGatewayRecovered(deps, input.merchantId, accepted.configId, accepted.provider).catch((e: unknown) => console.error("health", e instanceof Error ? e.message : "unknown"));
    return result;
  } catch (error) {
    // The charge was rolled back with everything else; the gateway's refusal is kept for its health.
    if (refused.configId && refused.provider) await recordGatewayError(deps, input.merchantId, refused.configId, refused.provider).catch((e: unknown) => console.error("health", e instanceof Error ? e.message : "unknown"));
    throw error;
  }
}

async function createPaymentOnce(deps: Deps, claims: AuthClaims, key: string, input: CreatePaymentInput, card: CardInput | undefined, onRefused: (configId: string, provider: string) => void, onAccepted: (configId: string, provider: string) => void) {
  return idempotent(deps, claims.sub, key, { route: "createPayment", body: input }, async (trx) => {
    const now = deps.now();
    const merchant = await trx.selectFrom("merchants").selectAll().where("merchant_id", "=", input.merchantId).executeTakeFirst();
    if (!merchant) throw new ApiError(404, "merchant_not_found", "No such merchant");

    // The store must be one of this merchant's (a store of another merchant looks the same as no store).
    if (input.storeId && !(await trx.selectFrom("stores").select("store_id").where("store_id", "=", input.storeId).where("merchant_id", "=", input.merchantId).executeTakeFirst())) throw new ApiError(422, "store_not_found", "No such store for this merchant", "store_id");

    // The method must be on for this store (a store row beats the merchant-wide row), at a gateway that is set up.
    const candidates = input.method === CASHIER_PROVIDER ? [cashierTarget(deps)] : await trx
      .selectFrom("enabled_methods as em")
      .innerJoin("provider_configs as pc", (join) => join.onRef("pc.provider_config_id", "=", "em.provider_config_id").onRef("pc.merchant_id", "=", "em.merchant_id"))
      .select(["em.store_id", "em.enabled", "em.priority", "em.min_amount", "em.max_amount", "pc.provider_config_id", "pc.provider", "pc.environment", "pc.config"])
      .where("em.merchant_id", "=", input.merchantId)
      .where("em.method", "=", input.method)
      .where("pc.environment", "=", deps.mode ?? "sandbox")
      .where("pc.status", "in", ["sandbox_ok", "active"])
      .where((eb) => (input.storeId ? eb.or([eb("em.store_id", "is", null), eb("em.store_id", "=", input.storeId)]) : eb("em.store_id", "is", null)))
      .execute();
    // A row of the store itself decides for that store, on or off; the merchant-wide rows only speak when the store has none.
    const own = candidates.filter((c) => c.store_id !== null);
    const chosen = (own.length ? own : candidates).filter((c) => c.enabled).sort((a, b) => a.priority - b.priority)[0];
    if (!chosen) throw new ApiError(422, "method_not_enabled", `${input.method} is not enabled for this merchant`, "method");
    const cfg = configOf(chosen);
    const adapter = adapterFor(deps, chosen.provider);
    const cap = adapter.capabilities(cfg).methods.find((m) => m.method === input.method);
    if (!cap) throw new ApiError(422, "method_not_enabled", `${chosen.provider} cannot do ${input.method}`, "method");
    if (input.method === "card" && !card) throw new ApiError(400, "invalid_request", "method card needs card", "card");
    const min = Math.max(chosen.min_amount ?? 0, cap.minAmount ?? 0);
    const max = Math.min(chosen.max_amount ?? Infinity, cap.maxAmount ?? Infinity);
    if (input.amount < min || input.amount > max) throw new ApiError(422, "amount_out_of_range", `Amount must be between ${min} and ${max === Infinity ? "no limit" : max}`, "amount", { min, ...(max === Infinity ? {} : { max }) });
    if (cap.maxExpirySeconds && input.expiresIn + merchant.grace_seconds > cap.maxExpirySeconds) throw new ApiError(422, "expires_in_out_of_range", `${input.method} cannot wait longer than ${cap.maxExpirySeconds - merchant.grace_seconds} seconds`, "expires_in");

    const expiresAt = new Date(now.getTime() + input.expiresIn * 1000);
    const acceptUntil = new Date(expiresAt.getTime() + merchant.grace_seconds * 1000);
    const paymentId = uuidv7(now);
    let payment: PaymentRow;
    try {
      payment = await trx
        .insertInto("payments")
        .values({ payment_id: paymentId, merchant_id: input.merchantId, store_id: input.storeId, client_id: claims.sub, reference: input.reference, purpose: input.purpose, amount: input.amount, method: input.method, livemode: chosen.environment === "live", description: input.description, metadata: JSON.stringify(input.metadata), expires_at: expiresAt, accept_until: acceptUntil, created_at: now, updated_at: now })
        .returningAll()
        .executeTakeFirstOrThrow();
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ApiError(409, "reference_in_use", "A payment for this reference and purpose already exists", "reference");
      throw error;
    }
    await emit(deps, trx, payment, "payment.created");

    // The attempt id comes from the client and its key, so a retry after a failed commit asks the gateway for the
    // same charge (same ref, same idempotency key) instead of a second one.
    const attemptId = deterministicId(claims.sub, key);
    const providerRef = `pay_${attemptId.replaceAll("-", "")}`;
    await trx.insertInto("attempts").values({ attempt_id: attemptId, payment_id: paymentId, merchant_id: input.merchantId, provider_config_id: chosen.provider_config_id, provider: chosen.provider, provider_ref: providerRef, method: input.method, created_at: now, updated_at: now }).execute();
    // The gateway is asked inside the transaction: if it fails, nothing is written and the same key can be retried.
    let charge;
    let unanswered = false;
    try {
      charge = await adapter.createCharge(cfg, { providerRef, method: input.method, amount: input.amount, expireAt: acceptUntil, description: input.description, metadata: input.metadata, idempotencyKey: attemptId, ...(card ? { card } : {}) });
    } catch (error) {
      // A card charge that may have gone through (no usable answer) is not rolled back: the attempt is kept, with no gateway id,
      // so the money is never "unknown payment" and a retry with the same key replays this answer instead of charging again.
      if (error instanceof ProviderError && error.outcomeUnknown) {
        await trx.insertInto("audit_log").values({ audit_id: uuidv7(deps.now()), merchant_id: input.merchantId, actor: "system", action: "payment.charge_outcome_unknown", object_type: "payment", object_id: paymentId, detail: JSON.stringify({ method: input.method, provider_ref: providerRef }), created_at: deps.now() }).execute();
        charge = { instruction: { kind: "card_processing" }, providerFee: null, providerTxnId: null };
        unanswered = true;
      } else {
        // A declined card is the card's answer, not a gateway fault: its own code, and no mark against the gateway's health.
        if (error instanceof CardDeclinedError) throw new ApiError(402, "card_declined", "The card was declined");
        // The gateway refused for what the payer asked (amount, phone), not for a fault of its own: a 422 the client can explain, and no mark against the gateway's health.
        if (error instanceof ProviderError && error.refusal) {
          console.error("gateway refused charge", chosen.provider, input.method, error.refusal);
          if (error.refusal === "phone_invalid") throw new ApiError(422, "phone_invalid", "The payer's phone number was not accepted", "metadata.customer_phone");
          throw new ApiError(422, "amount_out_of_range", `The gateway refused the amount as too ${error.refusal === "amount_too_low" ? "low" : "high"}`, "amount", { side: error.refusal === "amount_too_low" ? "min" : "max" });
        }
        if (error instanceof ProviderError) {
          // The gateway's own reason (a fixed sentence for cards, never card data) so an operator can see why a method fails.
          console.error("gateway refused charge", chosen.provider, input.method, error.message);
          if (chosen.provider_config_id) onRefused(chosen.provider_config_id, chosen.provider);
          // A gateway that said no (retryable = false) is not a gateway that failed to answer: a client must not tell the payer to try again.
          if (!error.retryable) throw new ApiError(422, "provider_refused", "The payment provider refused the charge");
          throw new ApiError(502, "provider_unavailable", "The payment provider did not accept the charge");
        }
        throw error;
      }
    }
    // A charge that got no answer is not a sign the gateway recovered.
    if (chosen.provider_config_id && !unanswered) onAccepted(chosen.provider_config_id, chosen.provider);
    const attempt = await trx.updateTable("attempts").set({ status: "pending", instruction: JSON.stringify(charge.instruction), provider_fee: charge.providerFee, provider_txn_id: charge.providerTxnId ?? null, updated_at: now }).where("attempt_id", "=", attemptId).returningAll().executeTakeFirstOrThrow();
    payment = await movePayment(deps, trx, payment, "pending");
    await emit(deps, trx, payment, "payment.pending");
    return { status: 201, body: paymentView(payment, [attempt], [], now) };
  });
}

async function load(deps: Deps, claims: AuthClaims, paymentId: string) {
  const payment = await deps.db.selectFrom("payments").selectAll().where("payment_id", "=", paymentId).executeTakeFirst();
  // A payment of a merchant the client has no grant for looks like a payment that does not exist.
  if (!payment || !claims.merchants.includes(payment.merchant_id)) throw new ApiError(404, "payment_not_found", "No such payment");
  const attempts = await deps.db.selectFrom("attempts").selectAll().where("payment_id", "=", paymentId).orderBy("attempt_id").execute();
  const refunds = await deps.db.selectFrom("refunds").selectAll().where("payment_id", "=", paymentId).orderBy("refund_id").execute();
  return { payment, attempts, refunds };
}

// When each payment was last asked about; the oldest entries go first so it cannot grow without limit.
const lastRefresh = new Map<string, number>();
const MAX_TRACKED = 5000;
const REFRESH_EVERY_MS = 5000;

export async function getPayment(deps: Deps, claims: AuthClaims, paymentId: string, refresh = false) {
  let { payment, attempts, refunds } = await load(deps, claims, paymentId);
  // `refresh` asks the gateway now, at most once every few seconds per payment.
  if (refresh && OPEN.includes(payment.status as PaymentStatus) && deps.now().getTime() - (lastRefresh.get(paymentId) ?? 0) >= REFRESH_EVERY_MS) {
    lastRefresh.delete(paymentId);
    lastRefresh.set(paymentId, deps.now().getTime());
    if (lastRefresh.size > MAX_TRACKED) lastRefresh.delete(lastRefresh.keys().next().value!);
    const open = attempts.filter((a) => a.status === "pending" || a.status === "requires_action").at(-1);
    if (open) {
      await pollAttempt(deps, open.attempt_id);
      ({ payment, attempts, refunds } = await load(deps, claims, paymentId));
    }
  }
  return paymentView(payment, attempts, refunds, deps.now());
}

export interface ListPaymentsQuery {
  merchantId: string;
  reference?: string;
  status?: string;
  storeId?: string;
  method?: string;
  createdFrom?: Date;
  createdTo?: Date;
  updatedSince?: Date;
  /** `asc` (oldest update first) is for clients that sync; `desc` (newest created first) is for a history screen. */
  order?: "asc" | "desc";
  cursor?: string;
  limit: number;
}

export async function listPayments(deps: Deps, claims: AuthClaims, q: ListPaymentsQuery) {
  assertMerchant(claims, q.merchantId);
  const desc = q.order === "desc";
  let query = deps.db.selectFrom("payments").selectAll().where("merchant_id", "=", q.merchantId);
  if (q.reference) query = query.where("reference", "=", q.reference);
  // One status, or several separated by commas (a screen groups statuses into one chip).
  if (q.status) query = query.where("status", "in", q.status.split(",").map((v) => v.trim()).filter(Boolean));
  if (q.storeId) query = query.where("store_id", "=", q.storeId);
  if (q.method) query = query.where("method", "=", q.method);
  if (q.createdFrom) query = query.where("created_at", ">=", q.createdFrom);
  if (q.createdTo) query = query.where("created_at", "<", q.createdTo);
  if (q.updatedSince) query = query.where("updated_at", ">=", q.updatedSince);
  // A history screen pages by creation time, which never changes, so a row does not jump between pages; a syncing client pages by update time.
  const key = desc ? "created_at" : "updated_at";
  if (q.cursor) {
    const parts = Buffer.from(q.cursor, "base64url").toString().split("|");
    // `c|time|id` belongs to a newest-first listing, `time|id` to a syncing one: a cursor of the other kind is refused, not misread.
    const [at, id] = desc ? (parts[0] === "c" && parts.length === 3 ? parts.slice(1) : []) : parts.length === 2 ? parts : [];
    if (!at || !id || Number.isNaN(Date.parse(at))) throw new ApiError(400, "invalid_cursor", "Bad cursor", "cursor");
    query = query.where(desc ? sql<boolean>`(created_at, payment_id) < (${new Date(at)}, ${id})` : sql<boolean>`(updated_at, payment_id) > (${new Date(at)}, ${id})`);
  }
  const rows = await query.orderBy(key, desc ? "desc" : "asc").orderBy("payment_id", desc ? "desc" : "asc").limit(q.limit + 1).execute();
  const page = rows.slice(0, q.limit);
  const ids = page.map((p) => p.payment_id);
  const attempts = ids.length ? await deps.db.selectFrom("attempts").selectAll().where("payment_id", "in", ids).orderBy("attempt_id").execute() : [];
  const refunds = ids.length ? await deps.db.selectFrom("refunds").selectAll().where("payment_id", "in", ids).orderBy("refund_id").execute() : [];
  const last = page.at(-1);
  return {
    data: page.map((p) => paymentView(p, attempts.filter((a) => a.payment_id === p.payment_id), refunds.filter((r) => r.payment_id === p.payment_id), deps.now())),
    next_cursor: rows.length > q.limit && last ? Buffer.from(`${desc ? `c|${last.created_at.toISOString()}` : last.updated_at.toISOString()}|${last.payment_id}`).toString("base64url") : null,
  };
}

/** Stops waiting for a payment. A confirmation that arrives after this is auto-cancelled and refunded. */
export async function cancelPayment(deps: Deps, claims: AuthClaims, key: string, paymentId: string) {
  await load(deps, claims, paymentId); // 404 unless the client is granted this payment's merchant
  const answer = await idempotent<{ attempts: string[] }>(deps, claims.sub, key, { route: `cancel:${paymentId}`, body: {} }, async (trx) => {
    const payment = await trx.selectFrom("payments").selectAll().where("payment_id", "=", paymentId).forUpdate().executeTakeFirstOrThrow();
    if (payment.status === "cancelled") return { status: 200, body: { attempts: [] } };
    if (!OPEN.includes(payment.status as PaymentStatus)) throw new ApiError(409, "payment_not_cancellable", `A ${payment.status} payment cannot be cancelled`);
    const now = deps.now();
    const open = await trx.selectFrom("attempts").selectAll().where("payment_id", "=", paymentId).where("status", "in", ["created", "requires_action", "pending"]).execute();
    for (const a of open) {
      assertAttemptMove(a.status as AttemptStatus, "cancelled");
      await trx.updateTable("attempts").set({ status: "cancelled", updated_at: now }).where("attempt_id", "=", a.attempt_id).execute();
    }
    const cancelled = await movePayment(deps, trx, payment, "cancelled", { cancelled_at: now, cancel_reason: "client_cancelled", cancelled_by: "client" });
    await emit(deps, trx, cancelled, "payment.cancelled", { reason: "client_cancelled", reason_text: reasonOf(cancelled)?.reason_text });
    return { status: 200, body: { attempts: open.map((a) => a.attempt_id) } };
  });
  // Best effort: a gateway that can cancel is asked to; if it does not answer, a late payment is auto-cancelled anyway.
  for (const id of answer.body.attempts) await cancelAtGateway(deps, id);
  return getPayment(deps, claims, paymentId);
}

async function cancelAtGateway(deps: Deps, attemptId: string): Promise<void> {
  const attempt = await deps.db.selectFrom("attempts").selectAll().where("attempt_id", "=", attemptId).executeTakeFirstOrThrow();
  const cfg = attempt.provider_config_id ? await deps.db.selectFrom("provider_configs").selectAll().where("provider_config_id", "=", attempt.provider_config_id).executeTakeFirst() : undefined;
  const adapter = adapterFor(deps, attempt.provider);
  const c = configOf(cfg ?? { environment: "sandbox", config: {} });
  if (adapter.capabilities(c).cancel !== "api" || !adapter.cancelCharge) return;
  try {
    await adapter.cancelCharge(c, attempt.provider_ref);
  } catch (error) {
    console.error("gateway cancel failed", attempt.provider, error instanceof Error ? error.message : "unknown");
  }
}

export interface PaidNotice {
  provider: string;
  providerRef: string;
  /** What the gateway says arrived. */
  paidAmount: number;
  /** The gateway's own payment time, when trusted. */
  paidAt: Date | null;
  source: "webhook" | "status_check" | "fake" | "manual";
}

export type ConfirmOutcome = { kind: "unknown_attempt" } | { kind: "already_processed" } | { kind: "accepted" | "auto_cancelled" | "duplicate_refunded"; paymentId: string };

/**
 * A gateway says a payment arrived. The caller has already authenticated the notice or fetched it from
 * the gateway (never from a browser); this decides what it means (state.ts) and writes the result,
 * the ledger entry, the refund and the event in one transaction. Repeating a notice changes nothing.
 */
export async function confirmPaid(deps: Deps, notice: PaidNotice): Promise<ConfirmOutcome> {
  const { outcome, refundId } = await deps.db.transaction().execute((trx) => applyPaid(deps, trx, notice));
  if (refundId) await executeRefund(deps, refundId).catch((error: unknown) => console.error("auto refund failed", error instanceof Error ? error.message : "unknown"));
  return outcome;
}

async function applyPaid(deps: Deps, trx: Transaction<DB>, notice: PaidNotice): Promise<{ outcome: ConfirmOutcome; refundId: string | null }> {
  let refundId: string | null = null;
  const outcome = await (async (): Promise<ConfirmOutcome> => {
    const found = await trx.selectFrom("attempts").select("payment_id").where("provider", "=", notice.provider).where("provider_ref", "=", notice.providerRef).executeTakeFirst();
    if (!found) return { kind: "unknown_attempt" };
    const payment = await trx.selectFrom("payments").selectAll().where("payment_id", "=", found.payment_id).forUpdate().executeTakeFirstOrThrow();
    const attempt = await trx.selectFrom("attempts").selectAll().where("provider", "=", notice.provider).where("provider_ref", "=", notice.providerRef).forUpdate().executeTakeFirstOrThrow();
    if (attempt.paid_amount !== null) return { kind: "already_processed" };

    const now = deps.now();
    const decision = decideConfirmation({ status: payment.status as PaymentStatus, amount: payment.amount, expiresAt: payment.expires_at, acceptUntil: payment.accept_until }, { paidAmount: notice.paidAmount, paidAt: notice.paidAt, now });
    await trx.insertInto("ledger_entries").values({ ledger_entry_id: uuidv7(now), merchant_id: payment.merchant_id, payment_id: payment.payment_id, entry_type: "charge", amount: notice.paidAmount, source: notice.source, ref: notice.providerRef, created_at: now }).execute();

    if (decision.kind === "accept") {
      assertAttemptMove(attempt.status as AttemptStatus, "succeeded");
      await trx.updateTable("attempts").set({ status: "succeeded", paid_amount: notice.paidAmount, updated_at: now }).where("attempt_id", "=", attempt.attempt_id).execute();
      // Any other attempt still open is no longer needed.
      await trx.updateTable("attempts").set({ status: "cancelled", updated_at: now }).where("payment_id", "=", payment.payment_id).where("attempt_id", "<>", attempt.attempt_id).where("status", "in", ["created", "requires_action", "pending"]).execute();
      // `overpaid` is a marker for the excess, not extra money: the `charge` entry above already holds everything that arrived.
      if (decision.overpaid > 0) await trx.insertInto("ledger_entries").values({ ledger_entry_id: uuidv7(now), merchant_id: payment.merchant_id, payment_id: payment.payment_id, entry_type: "overpaid", amount: decision.overpaid, source: notice.source, ref: notice.providerRef, created_at: now }).execute();
      const paid = await movePayment(deps, trx, payment, "paid", { paid_at: notice.paidAt ?? now, substatus: null });
      await emit(deps, trx, paid, "payment.paid", { within_grace: decision.withinGrace, overpaid: decision.overpaid });
      return { kind: "accepted", paymentId: payment.payment_id };
    }

    // Money arrived that must go back: record it, refund it, and say why.
    const attemptPatch = { paid_amount: notice.paidAmount, failure_code: decision.reason, updated_at: now, ...(canMoveAttempt(attempt.status as AttemptStatus, "cancelled") ? { status: "cancelled" as const } : {}) };
    await trx.updateTable("attempts").set(attemptPatch).where("attempt_id", "=", attempt.attempt_id).execute();
    const refund = await insertRefund(deps, trx, { paymentId: payment.payment_id, merchantId: payment.merchant_id, attemptId: attempt.attempt_id, amount: decision.refundAmount, paidAmount: notice.paidAmount, reason: decision.reason, automatic: true, idempotencyKey: `auto:${attempt.attempt_id}`, requestedBy: "system" });
    if (refund.mode === "provider") refundId = refund.refund_id;

    if (decision.reason === "duplicate_payment") {
      // The payment stays paid; only the second payment goes back.
      await emit(deps, trx, payment, "refund.created", { refund_id: refund.refund_id, refund_amount: refund.amount, refund_status: refund.status, reason: decision.reason, reason_text: reasonOf({ ...payment, cancel_reason: decision.reason })?.reason_text });
      return { kind: "duplicate_refunded", paymentId: payment.payment_id };
    }
    const detail = { paid_at: (notice.paidAt ?? now).toISOString(), paid_amount: notice.paidAmount, previous_status: payment.status, previous_reason: payment.cancel_reason, attempt_id: attempt.attempt_id };
    const patch = { cancelled_at: now, cancel_reason: decision.reason as CancelReason, cancelled_by: "system", cancel_detail: JSON.stringify(detail), substatus: null };
    const cancelled =
      payment.status === "cancelled"
        ? await trx.updateTable("payments").set({ ...patch, version: payment.version + 1, updated_at: now }).where("payment_id", "=", payment.payment_id).returningAll().executeTakeFirstOrThrow()
        : await movePayment(deps, trx, payment, "cancelled", patch);
    const reason = reasonOf(cancelled)!;
    await emit(deps, trx, cancelled, "payment.auto_cancelled", { reason: reason.reason, reason_text: reason.reason_text, paid_at: detail.paid_at, paid_amount: notice.paidAmount, refund_id: refund.refund_id, refund_status: refund.status });
    return { kind: "auto_cancelled", paymentId: payment.payment_id };
  })();
  return { outcome, refundId };
}

/**
 * The cashier says the money was taken at the counter (cash, EDC, card tap). Only a `cashier` payment can be
 * confirmed this way, and only for exactly its amount: a mistyped sum is refused, nothing is recorded.
 * The same payment confirmed twice (two cashiers, a retry) is recorded once. Who may confirm is the caller's
 * job (Counter permissions); Pay records who the caller says it was.
 */
export async function confirmCashier(deps: Deps, claims: AuthClaims, key: string, paymentId: string, input: { amount: number; confirmedBy: string | null }) {
  await load(deps, claims, paymentId); // 404 unless granted
  let refundId: string | null = null;
  await idempotent<{ ok: true }>(deps, claims.sub, key, { route: `confirm-cashier:${paymentId}`, body: input }, async (trx) => {
    const payment = await trx.selectFrom("payments").selectAll().where("payment_id", "=", paymentId).forUpdate().executeTakeFirstOrThrow();
    if (payment.method !== CASHIER_PROVIDER) throw new ApiError(409, "not_cashier_payment", "Only a cashier payment can be confirmed by the cashier");
    if (input.amount !== payment.amount) throw new ApiError(422, "amount_mismatch", `The amount must be ${payment.amount}`, "amount");
    if (!["created", "pending", "failed", "paid"].includes(payment.status)) throw new ApiError(409, "payment_not_confirmable", `A ${payment.status} payment cannot be confirmed`);
    const attempt = await trx.selectFrom("attempts").selectAll().where("payment_id", "=", paymentId).where("provider", "=", CASHIER_PROVIDER).orderBy("attempt_id", "desc").executeTakeFirstOrThrow();
    const done = await applyPaid(deps, trx, { provider: CASHIER_PROVIDER, providerRef: attempt.provider_ref, paidAmount: input.amount, paidAt: deps.now(), source: "manual" });
    refundId = done.refundId;
    if (done.outcome.kind === "accepted") await trx.insertInto("audit_log").values({ audit_id: uuidv7(deps.now()), merchant_id: payment.merchant_id, actor: `client:${claims.sub}`, action: "payment.cashier_confirmed", object_type: "payment", object_id: paymentId, detail: JSON.stringify({ amount: input.amount, confirmed_by: input.confirmedBy }), created_at: deps.now() }).execute();
    return { status: 200, body: { ok: true } };
  });
  if (refundId) await executeRefund(deps, refundId).catch((error: unknown) => console.error("auto refund failed", error instanceof Error ? error.message : "unknown"));
  return getPayment(deps, claims, paymentId);
}

/** Asks the gateway about an open attempt and applies the answer through the same path as a webhook. */
export async function pollAttempt(deps: Deps, attemptId: string): Promise<void> {
  const attempt = await deps.db.selectFrom("attempts").selectAll().where("attempt_id", "=", attemptId).executeTakeFirstOrThrow();
  const cfg = attempt.provider_config_id ? await deps.db.selectFrom("provider_configs").selectAll().where("provider_config_id", "=", attempt.provider_config_id).executeTakeFirst() : undefined;
  const snap = await adapterFor(deps, attempt.provider).getCharge(configOf(cfg ?? { environment: "sandbox", config: {} }), attempt.provider_ref, { providerTxnId: attempt.provider_txn_id, method: attempt.method });
  if (snap.state === "paid" && snap.paidAmount !== null) {
    await confirmPaid(deps, { provider: attempt.provider, providerRef: attempt.provider_ref, paidAmount: snap.paidAmount, paidAt: snap.paidAt, source: "status_check" });
  }
}

// When each attempt was last asked about, so the worker does not hammer a gateway: bounded like `lastRefresh`.
const lastPolled = new Map<string, number>();

/** How long to leave an attempt alone between status checks: often while the guest is likely paying, rarely after. */
export function pollEveryMs(ageMs: number): number {
  return ageMs < 5 * 60_000 ? 10_000 : 60_000;
}

/**
 * The webhook is the fast path; this is the safety net for one that never arrives. Asks the gateway about
 * open attempts that are due (see `pollEveryMs`) and applies the answer through `confirmPaid`. A gateway that
 * does not answer is skipped, never fatal. Run by the worker; safe to repeat. Returns how many were asked.
 */
export async function pollOpenAttempts(deps: Deps, limit = 50): Promise<number> {
  const now = deps.now().getTime();
  const open = await deps.db
    .selectFrom("attempts as a")
    .innerJoin("payments as p", "p.payment_id", "a.payment_id")
    .select(["a.attempt_id", "a.created_at", "a.merchant_id", "a.provider_config_id", "a.provider"])
    .where("a.status", "in", ["pending", "requires_action"])
    .where("a.provider", "<>", CASHIER_PROVIDER)
    .where("p.status", "in", OPEN)
    .where("p.accept_until", ">", deps.now())
    .orderBy("a.created_at")
    .limit(limit * 4)
    .execute();
  let asked = 0;
  for (const a of open) {
    if (asked >= limit) break;
    if (now - (lastPolled.get(a.attempt_id) ?? 0) < pollEveryMs(now - a.created_at.getTime())) continue;
    lastPolled.delete(a.attempt_id);
    lastPolled.set(a.attempt_id, now);
    if (lastPolled.size > MAX_TRACKED) lastPolled.delete(lastPolled.keys().next().value!);
    asked += 1;
    await pollAttempt(deps, a.attempt_id).catch(async (error: unknown) => {
      console.error("poll failed", a.attempt_id, error instanceof Error ? error.message : "unknown");
      // A gateway that cannot answer a status check is as unavailable as one that refuses a charge; a refusal of the
      // question itself (not retryable: wrong transaction, missing id) says nothing about the gateway.
      if (error instanceof ProviderError && error.retryable && a.provider_config_id) await recordGatewayError(deps, a.merchant_id, a.provider_config_id, a.provider, a.attempt_id).catch((e: unknown) => console.error("health", e instanceof Error ? e.message : "unknown"));
    });
  }
  return asked;
}

/** Expires every open payment whose accept_until has passed. Run by the worker; safe to repeat. */
export async function expireDue(deps: Deps, limit = 100): Promise<number> {
  const due = await deps.db.selectFrom("payments").select("payment_id").where("status", "in", OPEN).where("accept_until", "<=", deps.now()).orderBy("accept_until").limit(limit).execute();
  let done = 0;
  for (const { payment_id } of due) {
    await deps.db.transaction().execute(async (trx) => {
      const payment = await trx.selectFrom("payments").selectAll().where("payment_id", "=", payment_id).forUpdate().executeTakeFirstOrThrow();
      if (!OPEN.includes(payment.status as PaymentStatus) || payment.accept_until.getTime() > deps.now().getTime()) return;
      const now = deps.now();
      await trx.updateTable("attempts").set({ status: "expired", updated_at: now }).where("payment_id", "=", payment_id).where("status", "in", ["created", "requires_action", "pending"]).execute();
      const expired = await movePayment(deps, trx, payment, "expired", { expired_at: now, cancel_reason: "expired_unpaid", substatus: null });
      await emit(deps, trx, expired, "payment.expired", { reason: "expired_unpaid", reason_text: reasonOf(expired)?.reason_text });
      done += 1;
    });
  }
  return done;
}

export function eventView(e: { event_id: string; seq: number; type: string; created_at: Date; merchant_id: string; livemode: boolean; data: unknown }) {
  return { event_id: e.event_id, seq: e.seq, type: e.type, created_at: e.created_at.toISOString(), merchant_id: e.merchant_id, livemode: e.livemode, data: e.data };
}

export async function listEvents(deps: Deps, claims: AuthClaims, q: { merchantId: string; after: number; limit: number }) {
  assertMerchant(claims, q.merchantId);
  const rows = await deps.db.selectFrom("events").selectAll().where("merchant_id", "=", q.merchantId).where("seq", ">", q.after).orderBy("seq").limit(q.limit).execute();
  const head = await deps.db.selectFrom("merchant_event_cursors").select("last_seq").where("merchant_id", "=", q.merchantId).executeTakeFirst();
  return {
    data: rows.map(eventView),
    head_seq: head?.last_seq ?? 0,
  };
}

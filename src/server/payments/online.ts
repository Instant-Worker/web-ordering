import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { classifyPaymentFailure, type PaymentFailure } from "@/lib/payments/failure";
import { PaymentProviderError, type GuestCard, type PaymentLineItem, type ProviderPaymentStatus } from "@/lib/integrations/payment-provider";
import { queueKitchenTicketsForOrder } from "@/server/counter/printing";
import { commitOrderLoyalty, holdOrderVouchersForPayment, releaseOrderLoyalty } from "@/server/crm-bridge/holds";
import type { DB } from "@/server/db/types";
import { promotionsOverLimit } from "@/server/promotions/runtime";
import { captureServerError, captureServerMessage, trackServer, type Actor } from "@/server/telemetry/posthog";
import { defaultProviderFactory, loadGatewayById, type PaymentGateway, type ProviderFactory } from "./gateway";
import { takeOrderIngredients } from "@/server/costing/deduction";
import { revalidateLateOrder } from "@/server/order/late-payment";
import { EXPIRY_GRACE_MS, closeMismatchEvents, keptAmount, lockOrderForPayment, takeOrderStock, voucherHoldUntil } from "./settlement";
import { refundThroughGateway, retryUnansweredRefunds } from "./auto-refund";

export { EXPIRY_GRACE_MS,   } from "./settlement";

/*
 * Online payments for orders paid before the kitchen sees them (ADR-034). Provider-neutral: the
 * gateway comes in as a PaymentGateway, and everything here is in integer rupiah.
 *
 * A payment's state changes only from a gateway status check (asked for by a verified notification,
 * the guest's status page, or the expiry sweep), never from what the browser reports. Every change
 * runs under a row lock on the payment and is a no-op when repeated, so a replayed notification, a
 * double poll and the sweep can race safely.
 */

type Db = Kysely<DB> | Transaction<DB>;

/** How long a payment row may wait for its gateway token before it counts as abandoned. */
const TOKEN_WAIT_MS = 60_000;
/** The token of a card payment that waits for the guest's card details (PAY-14); the gateway has not been asked yet. */
export const CARD_WAITING = "card";
/** The status page may ask the gateway about one payment at most this often. */
const CHECK_INTERVAL_MS = 5_000;

type OnlinePaymentStatus = "pending" | "paid" | "expired" | "failed" | "cancelled";

/** What the guest's browser may know about a payment: enough to open the gateway's page, nothing more. */
export interface GuestPaymentSession {
  paymentId: string;
  status: OnlinePaymentStatus;
  token: string | null;
  redirectUrl: string | null;
  expiresAt: Date | null;
  /** The method code the guest chose (`qris`, `va_bca`, `ovo`), so the page knows what to draw. */
  method: string | null;
}

export class OnlinePaymentError extends Error {
  constructor(
    readonly code: "payment_unavailable" | "payment_in_progress",
    message: string,
    /** Why the gateway did not open it, when that is something a guest can act on (a total under the minimum, a wrong phone number). */
    readonly failure?: PaymentFailure,
  ) {
    super(message);
    this.name = "OnlinePaymentError";
  }
}

export interface PaymentDeps {
  providerFactory?: ProviderFactory;
}

/** The newest gateway payment of an order, as the guest may see it. */
export async function latestPaymentSession(db: Db, merchantId: string, orderId: string): Promise<GuestPaymentSession | null> {
  const row = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .leftJoin("merchant_payment_methods as mpm", "mpm.id", "p.merchant_payment_method_id")
    .select(["p.id", "p.status", "p.provider_token", "p.checkout_url", "p.expires_at", "mpm.payment_method_code as method"])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", merchantId)
    .where("p.integration_id", "is not", null)
    // A QRIS shown at the counter (device_id set) is the counter's (counter/qris.ts), not the guest's.
    .where("p.device_id", "is", null)
    // The open payment first (there is at most one), then the one that paid, then the newest.
    .orderBy(sql`CASE p.status WHEN 'pending' THEN 0 WHEN 'paid' THEN 1 ELSE 2 END`)
    .orderBy("p.created_at", "desc")
    .orderBy("p.id")
    .executeTakeFirst();
  if (!row) return null;
  const pending = row.status === "pending";
  return {
    paymentId: row.id,
    status: row.status as OnlinePaymentStatus,
    // A token is only useful, and only shown, while the payment can still be paid.
    token: pending ? row.provider_token : null,
    redirectUrl: pending ? row.checkout_url : null,
    expiresAt: row.expires_at,
    method: row.method,
  };
}

export interface StartPaymentInput {
  merchantId: string;
  storeId: string;
  orderId: string;
  amount: number;
  /** Methods the guest may use, the first being the one recorded until the gateway says which was used. */
  methods: { code: string; merchantPaymentMethodId: string }[];
  items: PaymentLineItem[];
  expiryMinutes: number;
  finishUrl: string | null;
  customerName: string | null;
  /** The payer's phone, for the wallets that ask for it (OVO). Optional: only sent to the gateway when a wallet needs it. */
  customerPhone?: string | null;
}

/**
 * Starts the gateway payment for an order waiting for payment, or returns the one already open. Call it
 * only after the cart was re-checked against the menu (a cart is not a reservation).
 */
export async function startPayment(db: Kysely<DB>, gateway: PaymentGateway, input: StartPaymentInput, now: Date = new Date()): Promise<GuestPaymentSession> {
  if (!input.methods.length) throw new OnlinePaymentError("payment_unavailable", "no payment method for this order");
  const paymentId = randomUUID();
  const expiresAt = new Date(now.getTime() + input.expiryMinutes * 60_000);
  const opened = await db.transaction().execute(async (trx) => {
    // The order's lock makes two taps (or a retry racing the first request) open one payment. It is
    // taken in the one lock order (lockOrderForPayment), the same as Counter's.
    const order = await lockOrderForPayment(trx, input.merchantId, input.orderId);
    if (!order || order.store_id !== input.storeId) throw new OnlinePaymentError("payment_unavailable", "the order is not waiting for payment");
    // Paid, or taken over by the counter (`pay_at_counter`): another payment could charge the guest twice.
    if (order.status !== "pending_payment" || order.payment_status !== "pending" || Number(order.grand_total) !== input.amount) return "closed" as const;
    const open = await trx
      .selectFrom("payments")
      .select(["id", "provider_token", "created_at"])
      .where("order_id", "=", input.orderId)
      .where("status", "=", "pending")
      .where("integration_id", "is not", null)
      .executeTakeFirst();
    if (open?.provider_token) return "open" as const;
    if (open) {
      if (now.getTime() - new Date(open.created_at).getTime() < TOKEN_WAIT_MS) return "in_progress" as const;
      // The request that made it never got a token back; no guest can have paid it.
      await trx.updateTable("payments").set({ status: "failed" }).where("id", "=", open.id).where("status", "=", "pending").execute();
    }
    const attempts = await trx
      .selectFrom("payments")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("order_id", "=", input.orderId)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("payments")
      .values({
        id: paymentId,
        order_id: input.orderId,
        integration_id: gateway.integrationId,
        merchant_payment_method_id: input.methods[0].merchantPaymentMethodId,
        amount: input.amount,
        status: "pending",
        // The gateway's order id is this payment's id: unique, and never reused for another cart.
        provider_ref: paymentId,
        // A card payment has no gateway call until the guest types the card (payWithCard): it waits with this marker.
        provider_token: input.methods[0].code === "card" ? CARD_WAITING : null,
        idempotency_key: `order:${input.orderId}:payment:${Number(attempts.count) + 1}`,
        expires_at: expiresAt,
        created_at: now,
      })
      .execute();
    // The order's voucher stays held while this payment waits (#145, ADR-062).
    await holdOrderVouchersForPayment(trx, input.merchantId, input.orderId, voucherHoldUntil(expiresAt));
    return "created" as const;
  });
  if (opened === "in_progress") throw new OnlinePaymentError("payment_in_progress", "the payment for this order is being opened");
  if (opened !== "created") {
    const session = await latestPaymentSession(db, input.merchantId, input.orderId);
    if (!session) throw new OnlinePaymentError("payment_unavailable", "the order is not waiting for payment");
    return session;
  }

  // The card is asked for on the status page; the gateway is called there, with the card (payWithCard).
  if (input.methods[0].code === "card") return (await latestPaymentSession(db, input.merchantId, input.orderId))!;

  try {
    const checkout = await gateway.provider.createCheckout({
      providerPaymentId: paymentId,
      amountRupiah: input.amount,
      currency: "IDR",
      items: input.items,
      methods: input.methods.map((m) => m.code),
      expiryMinutes: input.expiryMinutes,
      finishUrl: input.finishUrl,
      customer: input.customerName || input.customerPhone ? { firstName: input.customerName, phone: input.customerPhone ?? null } : null,
    });
    await db
      .updateTable("payments")
      .set({ provider_token: checkout.token, checkout_url: checkout.redirectUrl })
      .where("id", "=", paymentId)
      .where("status", "=", "pending")
      .execute();
  } catch (error) {
    // Without a token the guest cannot pay this payment, so it is closed and a retry opens a new one.
    await db.updateTable("payments").set({ status: "failed" }).where("id", "=", paymentId).where("status", "=", "pending").execute();
    if (!(error instanceof PaymentProviderError)) throw error;
    console.error(`payment ${paymentId} for order ${input.orderId} was not opened: ${error.message}`);
    const failure = classifyPaymentFailure(error, input.amount);
    // A total under the minimum or a wrong phone number is the guest's to fix, not a gateway fault worth an alert.
    const guestFault = failure.reason === "below_minimum" || failure.reason === "above_maximum" || failure.reason === "phone_invalid";
    if (!error.retryable && !guestFault) captureServerError(error, { service: "order", tags: { area: "payments", order_id: input.orderId, payment_id: paymentId } });
    throw new OnlinePaymentError("payment_unavailable", error.message, failure);
  }
  trackServer("order.payment_started", { order_id: input.orderId, payment_id: paymentId, provider: gateway.provider.provider, total_rupiah: input.amount }, paymentActor(paymentId, input.merchantId, input.storeId));
  return (await latestPaymentSession(db, input.merchantId, input.orderId))!;
}

export class CardPaymentError extends Error {
  constructor(
    readonly code: "not_waiting_for_card" | "card_refused" | "payment_unavailable",
    message: string,
  ) {
    super(message);
    this.name = "CardPaymentError";
  }
}

/**
 * Charges the card a guest typed for an order that waits for one. The card is in memory for this call only: it goes to
 * the gateway in `createCheckout` and nowhere else (not the database, a log, telemetry or an error). The order is paid
 * only when the gateway says so later (ADR-034); a 3-D Secure page comes back as `redirectUrl`. When the gateway refuses
 * the card, this payment is closed and a new one waits for the next card, so the guest can try another one.
 */
export async function payWithCard(
  db: Kysely<DB>,
  gateway: PaymentGateway,
  input: { merchantId: string; orderId: string; card: GuestCard; customerName: string | null },
  now: Date = new Date(),
): Promise<GuestPaymentSession> {
  const waiting = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["p.id", "p.amount", "p.expires_at"])
    .where("o.id", "=", input.orderId)
    .where("o.merchant_id", "=", input.merchantId)
    .where("o.status", "=", "pending_payment")
    .where("p.status", "=", "pending")
    .where("p.provider_token", "=", CARD_WAITING)
    .where("p.integration_id", "is not", null)
    .executeTakeFirst();
  if (!waiting || !waiting.expires_at || waiting.expires_at.getTime() <= now.getTime()) throw new CardPaymentError("not_waiting_for_card", "the order is not waiting for a card");
  // Claim it first: two taps must charge the card once.
  const claimed = await db.updateTable("payments").set({ provider_token: "card_sending" }).where("id", "=", waiting.id).where("status", "=", "pending").where("provider_token", "=", CARD_WAITING).executeTakeFirst();
  if (Number(claimed.numUpdatedRows) !== 1) throw new CardPaymentError("not_waiting_for_card", "the card is already being sent");
  try {
    const checkout = await gateway.provider.createCheckout({
      providerPaymentId: waiting.id,
      amountRupiah: Number(waiting.amount),
      currency: "IDR",
      items: [],
      methods: ["card"],
      expiryMinutes: Math.max(1, Math.ceil((waiting.expires_at.getTime() - now.getTime()) / 60_000)),
      finishUrl: null,
      customer: { firstName: input.customerName, phone: input.card.phone },
      card: input.card,
    });
    // The card is already with the gateway: one more try if this write fails, so the payment is not left "sending" for good.
    const keep = () => db.updateTable("payments").set({ provider_token: checkout.token, checkout_url: checkout.redirectUrl }).where("id", "=", waiting.id).where("status", "=", "pending").execute();
    await keep().catch(keep);
  } catch (error) {
    // No answer, or a gateway fault (retryable): the card may already be charged. The same payment is released for another try:
    // Pay keys the charge by this payment's id, so the retry gets the first answer back and never charges twice.
    if (error instanceof PaymentProviderError && error.retryable) {
      await db.updateTable("payments").set({ provider_token: CARD_WAITING }).where("id", "=", waiting.id).where("status", "=", "pending").where("provider_token", "=", "card_sending").execute();
      console.error(`card payment ${waiting.id} for order ${input.orderId} got no answer: ${error.message}`);
      throw new CardPaymentError("payment_unavailable", "the gateway did not answer");
    }
    // The gateway refused the card: this payment cannot be reused for another card, so it is closed and a new one waits.
    await db.transaction().execute(async (trx) => {
      const old = await trx.updateTable("payments").set({ status: "failed" }).where("id", "=", waiting.id).where("status", "=", "pending").returningAll().executeTakeFirst();
      if (!old) return;
      const attempts = await trx.selectFrom("payments").select((eb) => eb.fn.countAll<string>().as("count")).where("order_id", "=", input.orderId).executeTakeFirstOrThrow();
      const id = randomUUID();
      await trx
        .insertInto("payments")
        .values({ id, order_id: input.orderId, integration_id: old.integration_id, merchant_payment_method_id: old.merchant_payment_method_id, amount: old.amount, status: "pending", provider_ref: id, provider_token: CARD_WAITING, idempotency_key: `order:${input.orderId}:payment:${Number(attempts.count) + 1}`, expires_at: old.expires_at, created_at: now })
        .execute();
    });
    if (!(error instanceof PaymentProviderError)) throw error;
    // Only the status and the kind of failure are logged: never the card, and not the message beyond Pay's own words.
    console.error(`card payment ${waiting.id} for order ${input.orderId} was not accepted: ${error.message}`);
    captureServerError(error, { service: "order", tags: { area: "payments", order_id: input.orderId, payment_id: waiting.id } });
    throw new CardPaymentError("card_refused", "the gateway did not take the card");
  }
  trackServer("order.payment_started", { order_id: input.orderId, payment_id: waiting.id, provider: gateway.provider.provider, total_rupiah: Number(waiting.amount) }, paymentActor(waiting.id, input.merchantId));
  return (await latestPaymentSession(db, input.merchantId, input.orderId))!;
}

/** A payment is its own anonymous analytics actor, so its started and terminal events form a funnel. */
export function paymentActor(paymentId: string, merchantId: string, storeId?: string): Actor {
  return { distinctId: `anonymous:payment:${paymentId}`, merchantId, storeId };
}

export type ApplyOutcome =
  | "paid"
  | "unchanged"
  | "pending"
  | "ended"
  | "expired"
  | "rejected_mismatch"
  | "duplicate_payment"
  | "needs_refund"
  | "needs_review";

/** Why an order was cancelled when its payment failed. A late settlement never brings it back (#489). */
export const PAYMENT_ENDED = "payment_failed";

/**
 * Why a late settlement for an order its own payment ended is returned, as staff read it in Studio
 * (#489 option B, ADR-074): the guest was told the payment failed and may have ordered again.
 */
const PAYMENT_ENDED_REFUND = "Pembayaran online masuk setelah pesanan ini berakhir karena pembayarannya gagal, jadi pesanan tidak diteruskan ke dapur.";

/** Orders a late payment may bring back: still waiting, or ended by the payment clock (#366). */
const REVIVABLE = ["pending_payment", "expired"];

/** Runs in the caller's transaction when it has one (a Counter command), otherwise in a new one. */
function inTransaction<T>(db: Kysely<DB>, run: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
  return db.isTransaction ? run(db as Transaction<DB>) : db.transaction().execute(run);
}

export interface ApplyOptions {
  /** Why the payment was ended by Servana rather than by the gateway, for the order's history. */
  note?: string;
  /** False when the same mismatch was already reported (a gateway resending one notification). */
  reportMismatch?: boolean;
}

/**
 * What applying a status did. `refundRupiah` is set when part or all of a settled payment was flagged
 * for a refund (a pending `refunds` row): all of it for `duplicate_payment` and `needs_refund`, the
 * excess over what the order still owed for `paid`.
 */
export interface AppliedStatus {
  outcome: ApplyOutcome;
  orderId: string;
  storeId: string;
  endedStatus?: OnlinePaymentStatus;
  refundRupiah?: number;
  /** A refund row to send back through the gateway once this commits (#489). */
  autoRefundId?: string;
}

/** Outcomes after which the payment is settled one way or the other. */
const RESOLVED: ApplyOutcome[] = ["paid", "duplicate_payment", "needs_refund", "expired", "ended"];

/**
 * Applies a gateway status to one payment. `source` records which verified path asked. Returns what
 * happened; the caller queues kitchen tickets when the outcome is "paid".
 */
export async function applyProviderStatus(
  db: Kysely<DB>,
  merchantId: string,
  paymentId: string,
  status: ProviderPaymentStatus,
  source: "notification" | "status_check",
  now: Date = new Date(),
  options: ApplyOptions = {},
): Promise<AppliedStatus> {
  return inTransaction(db, async (trx) => {
    const applied = await applyIn(trx, merchantId, paymentId, status, source, now, options);
    if (RESOLVED.includes(applied.outcome)) await closeMismatchEvents(trx, paymentId, now);
    return applied;
  });
}

async function applyIn(
  trx: Transaction<DB>,
  merchantId: string,
  paymentId: string,
  status: ProviderPaymentStatus,
  source: "notification" | "status_check",
  now: Date,
  options: ApplyOptions,
): Promise<AppliedStatus> {
  {
    // The one lock order (lockOrderForPayment): the order's advisory lock and row, then the payment
    // row. This first read only finds the order; everything is read again under the locks.
    const target = await trx
      .selectFrom("payments as p")
      .innerJoin("orders as o", "o.id", "p.order_id")
      .select("o.id")
      .where("p.id", "=", paymentId)
      .where("o.merchant_id", "=", merchantId)
      .executeTakeFirstOrThrow();
    await lockOrderForPayment(trx, merchantId, target.id);
    const payment = await trx
      .selectFrom("payments as p")
      .innerJoin("orders as o", "o.id", "p.order_id")
      .select([
        "p.id",
        "p.status",
        "p.amount",
        "p.integration_id",
        "p.expires_at",
        "p.provider_transaction_id",
        "o.id as order_id",
        "o.store_id",
        "o.status as order_status",
        "o.payment_status as order_payment_status",
        "o.grand_total",
        "o.cancel_reason",
      ])
      .where("p.id", "=", paymentId)
      .where("o.id", "=", target.id)
      .where("o.merchant_id", "=", merchantId)
      .forUpdate("p")
      .executeTakeFirstOrThrow();
    const result = (outcome: ApplyOutcome, refundRupiah?: number, endedStatus?: OnlinePaymentStatus): AppliedStatus => ({ outcome, orderId: payment.order_id, storeId: payment.store_id, ...(endedStatus ? { endedStatus } : {}), ...(refundRupiah ? { refundRupiah } : {}) });
    const provider = {
      provider_status: status.rawStatus,
      provider_fraud_status: status.fraudStatus,
      provider_payment_type: status.paymentType,
      status_checked_at: now,
    };
    if (status.providerPaymentId !== payment.id) throw new Error(`status for ${status.providerPaymentId} applied to payment ${payment.id}`);

    const orderHistory = (from: string, to: string, note: string) =>
      trx.insertInto("order_status_history").values({ order_id: payment.order_id, from_status: from, to_status: to, actor_type: "system", note, created_at: now }).execute();

    if (status.state === "paid") {
      if (payment.status === "paid") return result("unchanged");
      const amount = Number(payment.amount);
      // The amount the gateway took must be the amount this payment asked for.
      if (status.grossAmountRupiah !== amount || !status.transactionId) {
        if (options.reportMismatch !== false) captureServerError(new Error("payment amount or transaction does not match"), {
          service: "order",
          tags: { area: "payments", payment_id: payment.id, order_id: payment.order_id, gateway_amount: status.grossAmountRupiah ?? "none", amount },
        });
        return result("rejected_mismatch");
      }
      // A transaction the gateway already settled on another payment is not this payment's money.
      const taken = await trx
        .selectFrom("payments")
        .select("id")
        .where("integration_id", "=", payment.integration_id)
        .where("provider_transaction_id", "=", status.transactionId)
        .where("id", "!=", payment.id)
        .executeTakeFirst();
      if (taken) {
        if (options.reportMismatch !== false) captureServerError(new Error("gateway transaction already applied to another payment"), { service: "order", tags: { area: "payments", payment_id: payment.id, other_payment_id: taken.id } });
        return result("rejected_mismatch");
      }
      const method = status.methodCode
        ? await trx
            .selectFrom("merchant_payment_methods")
            .select("id")
            .where("merchant_id", "=", merchantId)
            .where("payment_method_code", "=", status.methodCode)
            .executeTakeFirst()
        : undefined;
      await trx
        .updateTable("payments")
        .set({
          ...provider,
          status: "paid",
          paid_at: now,
          provider_transaction_id: status.transactionId,
          verified_via: source,
          ...(method ? { merchant_payment_method_id: method.id } : {}),
        })
        .where("id", "=", payment.id)
        .execute();

      // The guest's money is taken. The order keeps only what it still owed; the rest is flagged for a
      // refund (a pending `refunds` row staff action in Studio) and reported. When the order cannot take
      // any of it (paid another way, cancelled by the shop, or owing more than this payment) it is left
      // exactly as it is and the whole payment is flagged.
      const flagRefund = async (refundAmount: number, reason: string, outcome: ApplyOutcome, auto = false): Promise<AppliedStatus> => {
        const refund = await trx
          .insertInto("refunds")
          .values({ order_id: payment.order_id, payment_id: payment.id, amount: refundAmount, reason, status: "pending", created_at: now })
          .returning("id")
          .executeTakeFirstOrThrow();
        // Sent back through the gateway after commit (auto-refund.ts); staff are told only if that fails.
        if (auto) return { ...result(outcome, refundAmount), autoRefundId: refund.id };
        captureServerError(new Error(`online payment needs a refund (${outcome})`), {
          service: "order",
          tags: { area: "payments", payment_id: payment.id, order_id: payment.order_id, status: payment.order_status, outcome, refund_rupiah: refundAmount },
        });
        return result(outcome, refundAmount);
      };
      // The reasons are shown to staff in Studio (Pembayaran > Refund menunggu).
      const alreadyPaid = "Pesanan sudah dibayar dengan cara lain sebelum pembayaran online ini masuk.";
      if (payment.order_payment_status === "paid") return flagRefund(amount, alreadyPaid, "duplicate_payment");
      // Ended by its own payment: never revived, whatever the store and menu say now; the money goes back (#489 option B).
      if (payment.order_status === "cancelled" && payment.cancel_reason === PAYMENT_ENDED) return flagRefund(amount, PAYMENT_ENDED_REFUND, "needs_refund", true);
      if (!REVIVABLE.includes(payment.order_status)) {
        const why = payment.order_status === "cancelled" ? "Pesanan dibatalkan toko sebelum pembayaran online ini masuk." : "Pesanan tidak menunggu pembayaran lagi saat pembayaran online ini masuk.";
        return flagRefund(amount, why, "needs_refund");
      }
      // The order stopped waiting before the money came (it expired), so it was not
      // a reservation: it is revived only if the store takes orders now and every item is still sold at
      // its saved price (#366). Otherwise the payment stays paid and its whole amount waits for a refund.
      if (payment.order_status !== "pending_payment") {
        const check = await revalidateLateOrder(trx, merchantId, payment.order_id, now);
        if (!check.ok) return flagRefund(amount, check.message, "needs_refund");
      }
      // What the order still owes: its total less what its other payments keep (cash or EDC taken at the
      // counter after it took the order over, net of their refunds).
      const others = await trx
        .selectFrom("payments")
        .select(keptAmount("payments").as("kept"))
        .where("order_id", "=", payment.order_id)
        .where("status", "=", "paid")
        .where("id", "!=", payment.id)
        .execute();
      const outstanding = Number(payment.grand_total) - others.reduce((sum, row) => sum + Math.max(0, Number(row.kept)), 0);
      if (outstanding <= 0) return flagRefund(amount, alreadyPaid, "duplicate_payment");
      if (amount < outstanding) return flagRefund(amount, "Pembayaran online ini kurang dari sisa tagihan pesanan, jadi pesanan tetap dibayar di kasir.", "needs_refund");
      const excess = amount - outstanding;
      if (excess > 0) {
        const idr = (value: number) => `Rp${value.toLocaleString("id-ID")}`;
        await flagRefund(excess, `Pembayaran online ${idr(amount)} melebihi sisa tagihan ${idr(outstanding)}; kelebihannya dikembalikan.`, "paid");
      }
      await trx
        .updateTable("orders")
        .set({ payment_status: "paid", paid_at: now, status: "placed", cancelled_at: null, cancel_reason: null })
        .where("id", "=", payment.order_id)
        .execute();
      // An order brought back from expired or payment-ended had freed its promo uses, and another order
      // may have taken them. The guest paid the discounted total, so the order keeps it (ADR-044); a promo
      // now over its limit is written on the order's history and reported, like a voucher conflict. Each
      // name is quoted, so a name with a comma still reads as one promo.
      const overLimit = payment.order_status === "pending_payment" ? [] : await promotionsOverLimit(trx, merchantId, payment.order_id);
      if (overLimit.length) {
        captureServerMessage("late-paid order keeps a promo that is now over its limit", {
          service: "order",
          tags: { area: "payments", payment_id: payment.id, order_id: payment.order_id, promotions: overLimit.length },
        });
      }
      const overNote = overLimit.length ? `; promo over its limit after a late payment: ${overLimit.map((name) => JSON.stringify(name)).join(", ")}` : "";
      await orderHistory(payment.order_status, "placed", `payment ${payment.id} verified by ${source}${overNote}`);
      await takeOrderStock(trx, payment.order_id);
      // Ingredients of the order's recipes go with it, once per order item (ADR-051).
      await takeOrderIngredients(trx, merchantId, payment.order_id);
      // Points and vouchers held at checkout become final with the payment, in this transaction and
      // under its locks (ADR-035). A payment flagged above for a refund in full returned before this.
      await commitOrderLoyalty(trx, merchantId, payment.order_id, now);
      return result("paid", excess);
    }

    if (payment.status !== "pending") {
      await trx.updateTable("payments").set({ status_checked_at: now }).where("id", "=", payment.id).execute();
      if (payment.status === "paid" && status.state !== "other") {
        captureServerError(new Error(`paid payment reported as ${status.state}`), { service: "order", tags: { area: "payments", payment_id: payment.id } });
      }
      return result("unchanged");
    }

    const due = payment.expires_at !== null && now.getTime() >= new Date(payment.expires_at).getTime();
    const overdue = payment.expires_at !== null && now.getTime() >= new Date(payment.expires_at).getTime() + EXPIRY_GRACE_MS;
    // The guest never opened a method (not found) past the time, or the gateway still waits well past it.
    const expireLocally = (status.state === "not_found" && due) || (status.state === "pending" && overdue);
    const ended: OnlinePaymentStatus | null =
      status.state === "failed" ? "failed" : status.state === "cancelled" ? "cancelled" : status.state === "expired" || expireLocally ? "expired" : null;

    if (!ended) {
      await trx.updateTable("payments").set(provider).where("id", "=", payment.id).execute();
      if (status.state === "other") {
        captureServerError(new Error(`gateway reported ${status.rawStatus ?? "an unknown state"} for a pending payment`), { service: "order", tags: { area: "payments", payment_id: payment.id } });
      }
      return result(status.state === "review" ? "needs_review" : status.state === "other" ? "unchanged" : "pending");
    }
    await trx.updateTable("payments").set({ ...provider, status: ended }).where("id", "=", payment.id).execute();
    if (payment.order_status === "pending_payment") {
      const orderStatus = ended === "expired" ? "expired" : "cancelled";
      await trx
        .updateTable("orders")
        .set({
          status: orderStatus,
          payment_status: "unpaid",
          ...(orderStatus === "cancelled" ? { cancelled_at: now, cancel_reason: PAYMENT_ENDED } : {}),
        })
        .where("id", "=", payment.order_id)
        .where("status", "=", "pending_payment")
        .execute();
      await orderHistory("pending_payment", orderStatus, `payment ${payment.id} ${ended}${options.note ? ` (${options.note})` : ""}`);
      // The order ended unpaid, so what it held at checkout is given back (ADR-035). A late settlement
      // that revives an expired order commits the voucher again (commitOrderLoyalty); one its own payment
      // ended is never revived (ADR-074).
      await releaseOrderLoyalty(trx, merchantId, payment.order_id, now);
    }
    return result(ended === "expired" ? "expired" : "ended", undefined, ended);
  }
}

/**
 * Ends a pending payment without the gateway's word, when the gateway cannot be asked (its account is
 * gone, or it does not answer) and the payment is well past its time. `reason` is kept in the
 * payment's `provider_status` (prefixed `servana:`) and in the order's history. A settlement the
 * gateway still reports later goes through applyProviderStatus like any late payment: it may revive the
 * expired order (#366), or, when the order was paid another way meanwhile, is recorded as
 * `duplicate_payment` and reported for a refund. (An order cancelled because its own payment failed is
 * never revived; its late payment goes back through the gateway, ADR-074.)
 */
async function expirePaymentLocally(db: Kysely<DB>, merchantId: string, paymentId: string, reason: string, now: Date = new Date()): Promise<ApplyOutcome> {
  const applied = await applyProviderStatus(
    db,
    merchantId,
    paymentId,
    { providerPaymentId: paymentId, state: "expired", transactionId: null, grossAmountRupiah: null, methodCode: null, paymentType: null, rawStatus: `servana:${reason}`, fraudStatus: null },
    "status_check",
    now,
    { note: `ended by Servana: ${reason}` },
  );
  if (applied.outcome === "expired") {
    captureServerMessage("online payment expired without the gateway's answer", { service: "order", tags: { area: "payments", payment_id: paymentId, order_id: applied.orderId, reason } });
    trackServer("order.payment_ended", { order_id: applied.orderId, payment_id: paymentId, status: "expired", source: "status_check" }, paymentActor(paymentId, merchantId, applied.storeId));
  }
  return applied.outcome;
}

/**
 * Before a Counter command touches an order: when its gateway payment is past its time and grace,
 * asks the gateway once, and applies the answer only when the guest paid (or it waits for fraud
 * review), so a payment completed at Midtrans whose notification has not arrived is not taken twice.
 * Any other answer, or no answer, leaves the payment for the command to end (endPaymentForCounter).
 * Runs outside the command's transaction so the answer is kept even when the command is refused.
 * Never throws.
 */
export async function checkOverduePayment(db: Kysely<DB>, merchantId: string, orderId: string, deps: PaymentDeps = {}, now: Date = new Date()): Promise<void> {
  const payment = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["p.id", "p.integration_id"])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", merchantId)
    .where("p.status", "=", "pending")
    .where("p.integration_id", "is not", null)
    // A QRIS shown at the counter (device_id set) is the counter's (counter/qris.ts), not the guest's.
    .where("p.device_id", "is", null)
    .where("p.expires_at", "<=", new Date(now.getTime() - EXPIRY_GRACE_MS))
    .executeTakeFirst();
  if (!payment?.integration_id) return;
  try {
    const gateway = await loadGatewayById(db, merchantId, payment.integration_id, deps.providerFactory ?? defaultProviderFactory);
    if (!gateway) return;
    const status = await gateway.provider.getStatus(payment.id);
    if (status.state !== "paid" && status.state !== "review") return;
    const applied = await applyProviderStatus(db, merchantId, payment.id, status, "status_check", now);
    await afterPaid(db, applied, payment.id, "status_check", now, merchantId);
    await refundAfterCommit(db, gateway, applied, now);
  } catch (error) {
    console.error(`overdue payment ${payment.id} could not be checked before a counter command`, error);
    if (!(error instanceof PaymentProviderError && error.retryable)) captureServerError(error, { service: "order", tags: { area: "payments", payment_id: payment.id } });
  }
}

/**
 * After a status committed: a payment flagged for a refund is counted, and a paid order's kitchen
 * tickets are queued (a failure leaves the order for Counter, as with counter orders).
 */
async function afterPaid(
  db: Kysely<DB>,
  applied: AppliedStatus,
  paymentId: string,
  source: "notification" | "status_check",
  now: Date,
  merchantId: string,
) {
  if (applied.refundRupiah) {
    trackServer(
      "order.payment_needs_refund",
      { order_id: applied.orderId, payment_id: paymentId, reason: applied.outcome === "paid" ? "overpaid" : (applied.outcome as "duplicate_payment" | "needs_refund"), refund_rupiah: applied.refundRupiah },
      paymentActor(paymentId, merchantId, applied.storeId),
    );
  }
  if (applied.outcome === "expired" || applied.outcome === "ended") {
    const status = applied.endedStatus;
    if (status === "expired" || status === "failed" || status === "cancelled") {
      trackServer("order.payment_ended", { order_id: applied.orderId, payment_id: paymentId, status, source }, paymentActor(paymentId, merchantId, applied.storeId));
    }
    return;
  }
  if (applied.outcome !== "paid") return;
  trackServer("order.payment_verified", { order_id: applied.orderId, payment_id: paymentId, source }, paymentActor(paymentId, merchantId, applied.storeId));
  try {
    await queueKitchenTicketsForOrder(db, applied.storeId, applied.orderId, now);
  } catch (error) {
    console.error(`kitchen tickets for paid order ${applied.orderId} were not queued`, error);
  }
}

/**
 * After a status committed: a late payment for an order its own payment ended goes back through the
 * gateway (#489). Never throws; a failure leaves the refund in Refund menunggu for staff.
 */
async function refundAfterCommit(db: Kysely<DB>, gateway: PaymentGateway, applied: AppliedStatus, now: Date) {
  if (!applied.autoRefundId) return;
  try {
    await refundThroughGateway(db, gateway, applied.autoRefundId, now);
  } catch (error) {
    captureServerError(error, { service: "order", tags: { area: "payments", refund_id: applied.autoRefundId } });
  }
}

/** Asks the gateway for a payment's status and applies it. */
export async function syncPayment(
  db: Kysely<DB>,
  gateway: PaymentGateway,
  merchantId: string,
  paymentId: string,
  source: "notification" | "status_check",
  now: Date = new Date(),
  options: ApplyOptions = {},
): Promise<ApplyOutcome> {
  const status = await gateway.provider.getStatus(paymentId);
  const applied = await applyProviderStatus(db, merchantId, paymentId, status, source, now, options);
  await afterPaid(db, applied, paymentId, source, now, merchantId);
  await refundAfterCommit(db, gateway, applied, now);
  return applied.outcome;
}

/**
 * The guest's status page asks for this: the order's payment is checked with the gateway (at most every
 * CHECK_INTERVAL_MS) while it is pending, then the latest session is returned.
 */
export async function checkOrderPayment(
  db: Kysely<DB>,
  merchantId: string,
  orderId: string,
  deps: PaymentDeps = {},
  now: Date = new Date(),
): Promise<GuestPaymentSession | null> {
  const payment = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["p.id", "p.integration_id"])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", merchantId)
    .where("p.status", "=", "pending")
    .where("p.integration_id", "is not", null)
    // A QRIS shown at the counter (device_id set) is the counter's (counter/qris.ts), not the guest's.
    .where("p.device_id", "is", null)
    .executeTakeFirst();
  if (payment?.integration_id) {
    // Claims the check, so many open tabs or fast polling cost one gateway call per interval.
    const claimed = await db
      .updateTable("payments")
      .set({ status_checked_at: now })
      .where("id", "=", payment.id)
      .where((eb) => eb.or([eb("status_checked_at", "is", null), eb("status_checked_at", "<=", new Date(now.getTime() - CHECK_INTERVAL_MS))]))
      .executeTakeFirst();
    if (Number(claimed.numUpdatedRows) > 0) {
      try {
        const gateway = await loadGatewayById(db, merchantId, payment.integration_id, deps.providerFactory ?? defaultProviderFactory);
        if (gateway) await syncPayment(db, gateway, merchantId, payment.id, "status_check", now);
      } catch (error) {
        // The page keeps showing "waiting"; the next poll or the notification tries again.
        if (!(error instanceof PaymentProviderError && error.retryable)) captureServerError(error, { service: "order", tags: { area: "payments", payment_id: payment.id } });
      }
    }
  }
  return latestPaymentSession(db, merchantId, orderId);
}

/**
 * What the guest's "Saya sudah bayar" ended with: `paid` (the gateway says it settled), `pending` (not yet), `ended`
 * (it failed, expired or was cancelled), `unavailable` (the gateway did not answer, nothing changed) or `nothing_pending`
 * (no open payment of the guest's to ask about: already ended, a card, or never one).
 */
export type ManualCheckOutcome = "paid" | "pending" | "ended" | "unavailable" | "nothing_pending";

/**
 * The guest says they paid: the gateway is asked now, not from the answer it stored (`refreshStatus`; a gateway without it
 * is asked as the status page asks), and the answer goes through the same `syncPayment` as a notification, so only the
 * gateway's word, its amount and its status can mark the order paid. The browser sends nothing that decides it. It never
 * opens, cancels or ends a payment by itself. Only the guest's own open payment is asked about, never a counter QRIS or a
 * card that has no gateway payment yet.
 */
export async function checkPaymentNow(
  db: Kysely<DB>,
  merchantId: string,
  orderId: string,
  deps: PaymentDeps = {},
  now: Date = new Date(),
): Promise<{ outcome: ManualCheckOutcome; session: GuestPaymentSession | null }> {
  const answer = async (outcome: ManualCheckOutcome) => ({ outcome, session: await latestPaymentSession(db, merchantId, orderId) });
  const payment = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .leftJoin("merchant_payment_methods as mpm", "mpm.id", "p.merchant_payment_method_id")
    .select(["p.id", "p.integration_id", "p.created_at", "p.provider_token", "mpm.payment_method_code as method"])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", merchantId)
    .where("p.status", "=", "pending")
    .where("p.integration_id", "is not", null)
    .where("p.device_id", "is", null)
    .executeTakeFirst();
  if (!payment?.integration_id || payment.method === "card" || payment.provider_token === CARD_WAITING || payment.provider_token === "card_sending") return answer("nothing_pending");
  let outcome: ManualCheckOutcome;
  try {
    const gateway = await loadGatewayById(db, merchantId, payment.integration_id, deps.providerFactory ?? defaultProviderFactory);
    if (!gateway) return answer("unavailable");
    // The status page's own claim also moves on, so the poll does not ask again a moment after this.
    await db.updateTable("payments").set({ status_checked_at: now }).where("id", "=", payment.id).execute();
    const status = gateway.provider.refreshStatus ? await gateway.provider.refreshStatus(payment.id) : await gateway.provider.getStatus(payment.id);
    const applied = await applyProviderStatus(db, merchantId, payment.id, status, "status_check", now);
    await afterPaid(db, applied, payment.id, "status_check", now, merchantId);
    await refundAfterCommit(db, gateway, applied, now);
    outcome = applied.outcome === "paid" || applied.outcome === "needs_review" ? "paid" : applied.outcome === "ended" || applied.outcome === "expired" ? "ended" : "pending";
  } catch (error) {
    if (!(error instanceof PaymentProviderError && error.retryable)) captureServerError(error, { service: "order", tags: { area: "payments", payment_id: payment.id } });
    outcome = "unavailable";
  }
  trackServer(
    "order.pay_manual_check",
    { order_id: orderId, payment_id: payment.id, method: payment.method, outcome, seconds_open: Math.max(0, Math.round((now.getTime() - payment.created_at.getTime()) / 1000)) },
    paymentActor(payment.id, merchantId),
  );
  return answer(outcome);
}

/** `provider_status` of a payment the guest closed by leaving its page; Studio reads it to say so. */
export const GUEST_LEFT_PAYMENT = "servana:left_payment_page";

/**
 * What a guest leaving the payment page ended with: `cancelled` (the payment is closed and the order with it),
 * `paid` (it settled first, so nothing is cancelled), `unavailable` (the gateway did not answer, so nothing changed and
 * the guest may try again), or `nothing_pending` (no open payment: already ended, or never one).
 */
export type GuestCancelOutcome = "cancelled" | "paid" | "unavailable" | "nothing_pending";

/**
 * The guest chose to leave the page of a payment still open (QR, virtual account, e-wallet): the gateway is asked to
 * cancel it, so the code cannot be paid after the guest has gone. The gateway's answer is applied, so a payment that
 * settled a moment ago stays paid and is never cancelled. A gateway that cannot cancel (or still reports it open) is
 * left to expire on its own: Servana stops waiting here, and a settlement that still arrives goes the late-payment way
 * (flagged for a refund, never sent to the kitchen). Only the guest's own payment is touched, never a counter QRIS.
 */
export async function cancelGuestPayment(
  db: Kysely<DB>,
  merchantId: string,
  orderId: string,
  deps: PaymentDeps = {},
  now: Date = new Date(),
): Promise<{ outcome: GuestCancelOutcome; session: GuestPaymentSession | null }> {
  const answer = async (outcome: GuestCancelOutcome) => ({ outcome, session: await latestPaymentSession(db, merchantId, orderId) });
  const payment = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["p.id", "p.integration_id"])
    .where("o.id", "=", orderId)
    .where("o.merchant_id", "=", merchantId)
    .where("o.status", "=", "pending_payment")
    .where("p.status", "=", "pending")
    .where("p.integration_id", "is not", null)
    .where("p.device_id", "is", null)
    .executeTakeFirst();
  if (!payment?.integration_id) return answer("nothing_pending");
  let gateway: PaymentGateway | null;
  let status: ProviderPaymentStatus;
  try {
    gateway = await loadGatewayById(db, merchantId, payment.integration_id, deps.providerFactory ?? defaultProviderFactory);
    if (!gateway) return answer("unavailable");
    status = gateway.provider.cancel ? await gateway.provider.cancel(payment.id) : await gateway.provider.getStatus(payment.id);
  } catch (error) {
    if (!(error instanceof PaymentProviderError && error.retryable)) captureServerError(error, { service: "order", tags: { area: "payments", payment_id: payment.id } });
    return answer("unavailable");
  }
  const settled = status.state === "paid" || status.state === "review";
  // Still open at the gateway: Servana ends it here (the gateway lets it expire).
  const closing: ProviderPaymentStatus = settled || ["failed", "expired"].includes(status.state) ? status : { ...status, state: "cancelled", rawStatus: GUEST_LEFT_PAYMENT };
  const applied = await applyProviderStatus(db, merchantId, payment.id, closing, "status_check", now, { note: "guest left the payment page" });
  await afterPaid(db, applied, payment.id, "status_check", now, merchantId);
  await refundAfterCommit(db, gateway, applied, now);
  if (applied.outcome === "ended" || applied.outcome === "expired") {
    trackServer("order.payment_ended", { order_id: applied.orderId, payment_id: payment.id, status: "cancelled", source: "status_check" }, paymentActor(payment.id, merchantId, applied.storeId));
    return answer("cancelled");
  }
  return answer(applied.outcome === "paid" || applied.outcome === "needs_review" ? "paid" : "nothing_pending");
}

/** An open payment nobody asked the gateway about for this long is checked by the sweep (a lost notification, a guest who left the page). */
export const STALE_CHECK_MS = 60_000;

/**
 * Open payments still within their time that nobody has asked the gateway about lately: the guest closed the page and the
 * notification was lost or late, so without this a paid order would wait for the kitchen until the payment's expiry (15
 * minutes). The same claim as the status page (`status_checked_at`) keeps a poll and the sweep from both calling the gateway.
 */
async function reconcileOpenPayments(db: Kysely<DB>, deps: PaymentDeps, now: Date, limit: number, report: { checked: number; expired: number; paid: number; failed: number }) {
  const stale = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["p.id", "p.integration_id", "o.merchant_id"])
    .where("p.status", "=", "pending")
    .where("p.integration_id", "is not", null)
    .where("p.device_id", "is", null)
    // A card waiting for its details has no gateway payment to ask about yet.
    .where((eb) => eb.or([eb("p.provider_token", "is", null), eb("p.provider_token", "not in", [CARD_WAITING, "card_sending"])]))
    .where("p.expires_at", ">", now)
    .where("p.created_at", "<=", new Date(now.getTime() - STALE_CHECK_MS))
    .where((eb) => eb.or([eb("p.status_checked_at", "is", null), eb("p.status_checked_at", "<=", new Date(now.getTime() - STALE_CHECK_MS))]))
    .orderBy("p.created_at")
    .limit(limit)
    .execute();
  for (const row of stale) {
    try {
      const claimed = await db
        .updateTable("payments")
        .set({ status_checked_at: now })
        .where("id", "=", row.id)
        .where("status", "=", "pending")
        .where((eb) => eb.or([eb("status_checked_at", "is", null), eb("status_checked_at", "<=", new Date(now.getTime() - STALE_CHECK_MS))]))
        .executeTakeFirst();
      if (Number(claimed.numUpdatedRows) !== 1) continue;
      const gateway = await loadGatewayById(db, row.merchant_id, row.integration_id!, deps.providerFactory ?? defaultProviderFactory);
      if (!gateway) continue;
      report.checked += 1;
      const outcome = await syncPayment(db, gateway, row.merchant_id, row.id, "status_check", now);
      if (outcome === "paid") report.paid += 1;
      if (outcome === "expired" || outcome === "ended") report.expired += 1;
    } catch (error) {
      report.failed += 1;
      console.error(`payment ${row.id} could not be reconciled`, error);
    }
  }
}

/** Ends pending payments past their time, after one last check with the gateway. For a scheduler. */
export async function sweepExpiredPayments(db: Kysely<DB>, deps: PaymentDeps = {}, now: Date = new Date(), limit = 50) {
  const due = await db
    .selectFrom("payments as p")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["p.id", "p.integration_id", "p.expires_at", "o.merchant_id"])
    .where("p.status", "=", "pending")
    .where("p.integration_id", "is not", null)
    // A QRIS shown at the counter (device_id set) is the counter's (counter/qris.ts), not the guest's.
    .where("p.device_id", "is", null)
    .where("p.expires_at", "<=", now)
    .orderBy("p.expires_at")
    .limit(limit)
    .execute();
  const report = { checked: 0, expired: 0, paid: 0, failed: 0 };
  for (const row of due) {
    try {
      const gateway = await loadGatewayById(db, row.merchant_id, row.integration_id!, deps.providerFactory ?? defaultProviderFactory);
      if (!gateway) {
        // The gateway account (or its key) is gone, so nobody can ask about this payment again. Left
        // pending it would block the order at the counter for good, so it ends here; it is reported.
        if (now.getTime() >= new Date(row.expires_at!).getTime() + EXPIRY_GRACE_MS) {
          const outcome = await expirePaymentLocally(db, row.merchant_id, row.id, "gateway_unavailable", now);
          if (outcome === "expired") report.expired += 1;
        }
        continue;
      }
      report.checked += 1;
      const outcome = await syncPayment(db, gateway, row.merchant_id, row.id, "status_check", now);
      if (outcome === "paid") report.paid += 1;
      if (outcome === "expired" || outcome === "ended") report.expired += 1;
    } catch (error) {
      report.failed += 1;
      console.error(`payment ${row.id} could not be checked for expiry`, error);
    }
  }
  await reconcileOpenPayments(db, deps, now, limit, report);
  // A late payment's refund the gateway never answered is asked for again, with the same key (auto-refund.ts).
  await retryUnansweredRefunds(db, deps, now).catch((error: unknown) => captureServerError(error, { service: "order", tags: { area: "payments", job: "refund_retry" } }));
  return report;
}

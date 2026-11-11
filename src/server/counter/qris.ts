import { sql, type Kysely, type Transaction } from "kysely";
import { PaymentProviderError, type ProviderPaymentStatus } from "@/lib/integrations/payment-provider";
import type { DB } from "@/server/db/types";
import { defaultProviderFactory, loadGatewayById, type PaymentGateway, type ProviderFactory } from "@/server/payments/gateway";
import { gatewayCanTake, isGatewayOn } from "@/server/payments/providers";
import { EXPIRY_GRACE_MS, keptAmount } from "@/server/payments/settlement";
import { loadPrintSettings } from "@/server/printing/settings";
import { captureServerError } from "@/server/telemetry/posthog";
import { loadActor, lockKey, requirePermission, type CounterActor, type CounterDevice } from "./auth";
import { requireShift, type CounterContext } from "./context";
import { CounterError, TEST_ORDER_UNCHANGEABLE, notFound } from "./errors";
import { balance, checkMethodRange, paymentResult, settle } from "./payments";
import { printDocument, receiptStationProblem } from "./printing";
import { recountClosedShift } from "./shifts";

/*
 * QRIS shown on the counter (#154, ADR-055). The cashier asks for a QR for the bill (or a part of it);
 * the server records a pending gateway payment for that exact amount under the bill's locks, commits,
 * and only then asks the gateway for the charge through the payment-provider port, so a slow gateway
 * never holds the bill's locks. The QR is paid only when a status check or an authenticated
 * notification says so, with the amount and a transaction id no other payment holds; the browser never
 * marks it paid. Paid, it counts as any counter payment of the shift and closes the bill when it is the
 * last part. Paid after it was cancelled or expired, or when the bill no longer owes it, the money is
 * flagged for a refund (a pending `refunds` row), never kept silently. The QRIS that clears the bill
 * queues its receipt on the device that made the code, as a cash payment that clears it does.
 *
 * A counter QRIS is a gateway payment with `device_id` set; the guest's online checkout (online.ts)
 * leaves those alone. It needs a connection: there is no offline command for it.
 */

export const COUNTER_QRIS_MINUTES = 15;
/** At most one status call per payment this often, however fast the counter asks. */
const CHECK_INTERVAL_MS = 3_000;

export interface CounterQrisDeps {
  providerFactory?: ProviderFactory;
}

type Db = Kysely<DB> | Transaction<DB>;
type Target = { kind: "order" | "session"; id: string };

export type CounterQrisOutcome = "paid" | "pending" | "needs_review" | "ended" | "unchanged" | "rejected_mismatch" | "needs_refund";

const targetOf = (row: { order_id: string | null; table_session_id: string | null }): Target =>
  row.order_id ? { kind: "order", id: row.order_id } : { kind: "session", id: row.table_session_id! };

/** Whether the store can show QRIS at the counter now: the merchant's QRIS method is on, its gateway is on and takes QRIS, and the store's list allows it at the counter. */
export async function counterQrisAvailability(db: Db, device: Pick<CounterDevice, "merchantId" | "storeId">) {
  const method = await db
    .selectFrom("merchant_payment_methods as m")
    .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
    .select(["m.id"])
    .where("m.merchant_id", "=", device.merchantId)
    .where("m.payment_method_code", "=", "qris")
    .where("m.is_enabled", "=", true)
    .where("p.is_active", "=", true)
    .executeTakeFirst();
  if (!method) return null;
  const gateway = await isGatewayOn(db, device.merchantId);
  if (!gateway || !gatewayCanTake(gateway.providerCode, "qris")) return null;
  const storeRows = await db
    .selectFrom("store_payment_methods")
    .select(["merchant_payment_method_id", "is_enabled", "sources", "min_amount", "max_amount"])
    .where("store_id", "=", device.storeId)
    .execute();
  let range: { min: number | null; max: number | null } = { min: null, max: null };
  if (storeRows.length) {
    const row = storeRows.find((r) => r.merchant_payment_method_id === method.id);
    if (!row?.is_enabled || (row.sources && !row.sources.includes("console"))) return null;
    range = { min: row.min_amount === null ? null : Number(row.min_amount), max: row.max_amount === null ? null : Number(row.max_amount) };
  }
  return { merchantPaymentMethodId: method.id, integrationId: gateway.integrationId, range };
}

/** One counter QRIS of this store, or undefined. */
async function findCounterQris(db: Db, device: Pick<CounterDevice, "merchantId" | "storeId">, paymentId: string) {
  return db
    .selectFrom("payments as p")
    .innerJoin("ordering_devices as d", "d.id", "p.device_id")
    .innerJoin("integrations as i", "i.id", "p.integration_id")
    .select(["p.id", "p.status", "p.amount", "p.qr_string", "p.expires_at", "p.order_id", "p.table_session_id", "p.integration_id", "p.status_checked_at", "p.provider_status", "p.device_id", "p.paid_at"])
    .where("p.id", "=", paymentId)
    .where("d.store_id", "=", device.storeId)
    .where("i.merchant_id", "=", device.merchantId)
    .executeTakeFirst();
}

/** What the counter is told: the payment, and the bill as it stands now. */
async function answer(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, paymentId: string, now: Date) {
  const row = await findCounterQris(db, device, paymentId);
  if (!row) throw notFound("Pembayaran QRIS");
  const ctx: CounterContext = { db, device, actor, now, at: now, offline: false, orderBaseUrl: null };
  const bill = await paymentResult(ctx, targetOf(row), row.id);
  const print = await receiptOutcome(ctx, row, now);
  return {
    payment: {
      id: row.id,
      method: "qris",
      status: row.status as "pending" | "paid" | "expired" | "failed" | "cancelled",
      amount: Number(row.amount),
      // Shown only while the guest can still pay it.
      qrString: row.status === "pending" ? row.qr_string : null,
      expiresAt: row.expires_at,
      tendered: null,
      change: null,
    },
    order: bill.order,
    tableSession: bill.tableSession,
    ...print,
  };
}

/** How long after settlement a missing receipt job is taken as "not queued yet" rather than "not queued". */
const RECEIPT_QUEUE_GRACE_MS = 5_000;

/**
 * What became of the receipt of a paid QRIS, for the counter's answer: nothing to say unless this QRIS
 * cleared the bill; then the receipt (the bill, for a table) was queued at settlement, skipped by the
 * store's takeaway setting, or why it was not. The job is written just after the payment commits, so
 * within RECEIPT_QUEUE_GRACE_MS of settlement, with a printer in place, the answer is "not known yet"
 * (`printPending`), neither sent nor failed; the counter asks again after the window (reviews of #356, #358).
 */
async function receiptOutcome(
  ctx: CounterContext,
  row: { status: string; paid_at: Date | null; order_id: string | null; table_session_id: string | null },
  now: Date,
): Promise<{ printError: string | null; printSkipped?: "takeaway_receipt_off"; printPending?: true; printPendingUntil?: string }> {
  if (row.status !== "paid" || !row.paid_at) return { printError: null };
  const target = targetOf(row);
  // "This QRIS cleared the bill" is read as "its orders were paid at the moment it was": the settle path
  // in applyCounterQrisStatus stamps payments.paid_at and, through contextFor's `at`, orders.paid_at
  // with the same `now`. Change one and change the other.
  const cleared = await ctx.db
    .selectFrom("orders")
    .select("channel")
    .where(target.kind === "order" ? "id" : "table_session_id", "=", target.id)
    .where("merchant_id", "=", ctx.device.merchantId)
    .where("paid_at", "=", row.paid_at)
    .executeTakeFirst();
  if (!cleared) return { printError: null };
  const queued = await ctx.db
    .selectFrom("print_jobs")
    .select("id")
    .where("store_id", "=", ctx.device.storeId)
    .where(target.kind === "order" ? "order_id" : "table_session_id", "=", target.id)
    .where("type", "=", target.kind === "order" ? "receipt" : "bill")
    .where("created_at", ">=", row.paid_at)
    .executeTakeFirst();
  if (queued) return { printError: null };
  if (target.kind === "order" && cleared.channel === "takeaway" && !(await loadPrintSettings(ctx.db, ctx.device.merchantId, ctx.device.storeId)).takeawayReceipt) {
    return { printError: null, printSkipped: "takeaway_receipt_off" };
  }
  const problem = await receiptStationProblem(ctx);
  if (problem) return { printError: problem };
  // Measured from settlement (the payment's own stamp), so polling again does not extend it.
  // The deadline goes with the answer, so the counter asks again just after it and the window lives only here.
  const decidedAt = new Date(row.paid_at).getTime() + RECEIPT_QUEUE_GRACE_MS;
  if (now.getTime() < decidedAt) return { printError: null, printPending: true, printPendingUntil: new Date(decidedAt).toISOString() };
  return { printError: "Struk belum masuk antrean cetak." };
}

/**
 * Queues the receipt of a QRIS that cleared its bill, on the device that made the code, after the
 * payment is committed: the money is never undone by the paper. A store with no Kasir station is told to the counter by
 * `receiptOutcome`; anything else is reported, and the cashier can print from Pesanan.
 */
async function printClearedBill(db: Kysely<DB>, payment: { id: string; device_id: string | null; received_by: string | null }, target: Target, now: Date) {
  try {
    // In its own transaction, as a print command is: the job's duplicate guard is a transaction lock.
    await db.transaction().execute(async (trx) => {
      const ctx = await contextFor(trx, payment, now);
      if (target.kind === "session") {
        await printDocument(ctx, { kind: "bill", tableSessionId: target.id });
        return;
      }
      const order = await trx.selectFrom("orders").select("channel").where("id", "=", target.id).where("merchant_id", "=", ctx.device.merchantId).executeTakeFirstOrThrow();
      if (order.channel === "takeaway" && !(await loadPrintSettings(trx, ctx.device.merchantId, ctx.device.storeId)).takeawayReceipt) return;
      await printDocument(ctx, { kind: "receipt", orderId: target.id });
    });
  } catch (error) {
    if (error instanceof CounterError && error.details?.reason === "no_printer") return;
    captureServerError(error, { service: "counter", tags: { area: "printing", payment_id: payment.id } });
  }
}

export interface CounterQrisInput {
  id: string;
  orderId?: string;
  tableSessionId?: string;
  amount: number;
  shiftId?: string;
}

/**
 * Starts a counter QRIS, or returns the one with this id (the id is the idempotency key: asking again
 * after a lost answer never charges twice). Refused while the bill has another payment open.
 */
export async function startCounterQris(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, input: CounterQrisInput, deps: CounterQrisDeps = {}, now = new Date()) {
  requirePermission(actor, "payment.take");
  if (Boolean(input.orderId) === Boolean(input.tableSessionId)) throw new CounterError("invalid_input", "Isi orderId atau tableSessionId, salah satu.");
  const target: Target = input.orderId ? { kind: "order", id: input.orderId } : { kind: "session", id: input.tableSessionId! };

  let row = await findCounterQris(db, device, input.id);
  if (row && (row.order_id !== (input.orderId ?? null) || row.table_session_id !== (input.tableSessionId ?? null) || Number(row.amount) !== input.amount)) {
    throw new CounterError("conflict", "id ini sudah dipakai untuk pembayaran lain.", { reason: "payment_id_reused" });
  }
  if (!row) {
    const available = await counterQrisAvailability(db, device);
    if (!available) throw new CounterError("unprocessable", "QRIS belum aktif untuk toko ini.", { reason: "qris_unavailable" });
    // A QR on this bill past its time is asked about first ("Buat kode baru" after "Kode kedaluwarsa"):
    // paid, it counts; ended, it no longer blocks the new one.
    const stale = await db
      .selectFrom("payments")
      .select(["id", "integration_id"])
      .where(input.orderId ? "order_id" : "table_session_id", "=", target.id)
      .where("status", "=", "pending")
      .where("device_id", "is not", null)
      .where("integration_id", "is not", null)
      .where("expires_at", "<=", now)
      .execute();
    for (const old of stale) {
      const gateway = await loadGatewayById(db, device.merchantId, old.integration_id!, deps.providerFactory ?? defaultProviderFactory);
      if (gateway) await syncCounterQris(db, gateway, device.merchantId, old.id, "status_check", now).catch(() => undefined);
    }
    try {
      await db.transaction().execute(async (trx) => {
        const ctx: CounterContext = { db: trx, device, actor, now, at: now, offline: false, orderBaseUrl: null };
        const shift = await requireShift(ctx, input.shiftId);
        await lockKey(trx, `${target.kind}:${target.id}`);
        // No money is taken for a test order (ADR-058). The database refuses the row too, but as a 500;
        // this is the answer Counter knows how to show (review of #194).
        if (input.orderId) {
          const order = await trx.selectFrom("orders").select("is_test").where("id", "=", input.orderId).where("merchant_id", "=", device.merchantId).executeTakeFirst();
          if (order?.is_test) throw new CounterError("invalid_state", TEST_ORDER_UNCHANGEABLE, { reason: "test_order" });
        }
        // Under the bill's locks; also refuses while another QRIS or a guest's online payment is open on it.
        const { grandTotal, paid } = await balance(ctx, target);
        const outstanding = grandTotal - paid;
        if (outstanding <= 0) throw new CounterError("invalid_state", "Tagihan ini sudah lunas.", { outstanding: 0 });
        if (input.amount > outstanding) throw new CounterError("unprocessable", "Jumlah bayar melebihi sisa tagihan.", { outstanding });
        // The store's range for QRIS, as for cash and card (review of #194).
        checkMethodRange(available.range, input.amount, outstanding);
        await trx
          .insertInto("payments")
          .values({
            id: input.id,
            order_id: input.orderId ?? null,
            table_session_id: input.tableSessionId ?? null,
            merchant_payment_method_id: available.merchantPaymentMethodId,
            integration_id: available.integrationId,
            provider_ref: input.id,
            amount: input.amount,
            status: "pending",
            idempotency_key: `counter:${input.id}`,
            device_id: device.id,
            shift_id: shift.id,
            received_by: actor.membershipId,
            expires_at: new Date(now.getTime() + COUNTER_QRIS_MINUTES * 60_000),
            created_at: now,
          })
          .execute();
      });
    } catch (error) {
      // The same request sent twice at once: the first one's row is the answer.
      row = await findCounterQris(db, device, input.id);
      if (!row) throw error;
    }
    row = await findCounterQris(db, device, input.id);
    if (!row) throw new Error(`counter QRIS ${input.id} was not stored`);
  }
  if (row.status === "pending" && !row.qr_string) await charge(db, device, row.id, row.integration_id!, Number(row.amount), deps);
  return answer(db, device, actor, input.id, now);
}

/** Asks the gateway for the QR, once: the request that claims the payment charges it, the others wait for its answer. */
async function charge(db: Kysely<DB>, device: CounterDevice, paymentId: string, integrationId: string, amount: number, deps: CounterQrisDeps) {
  const claimed = await db
    .updateTable("payments")
    .set({ provider_status: "servana:charging" })
    .where("id", "=", paymentId)
    .where("status", "=", "pending")
    .where("qr_string", "is", null)
    .where("provider_status", "is", null)
    .executeTakeFirst();
  if (Number(claimed.numUpdatedRows) === 0) return;
  const fail = async (reason: string) => {
    await db.updateTable("payments").set({ status: "failed", provider_status: `servana:${reason}` }).where("id", "=", paymentId).where("status", "=", "pending").execute();
  };
  const gateway = await loadGatewayById(db, device.merchantId, integrationId, deps.providerFactory ?? defaultProviderFactory);
  if (!gateway?.provider.createQrisCharge) {
    await fail("no_qris_gateway");
    throw new CounterError("unprocessable", "QRIS belum aktif untuk toko ini.", { reason: "qris_unavailable" });
  }
  try {
    const qr = await gateway.provider.createQrisCharge({ providerPaymentId: paymentId, amountRupiah: amount, currency: "IDR", expiryMinutes: COUNTER_QRIS_MINUTES });
    await db.updateTable("payments").set({ qr_string: qr.qrString, provider_status: "pending" }).where("id", "=", paymentId).execute();
  } catch (error) {
    if (error instanceof PaymentProviderError && error.retryable) {
      // Unknown whether the gateway made it: the same id asks again (the gateway refuses a second
      // charge for one order id, and then it ends as failed and expires unpaid at the gateway).
      await db.updateTable("payments").set({ provider_status: null }).where("id", "=", paymentId).execute();
      throw new CounterError("unavailable", "Gateway pembayaran belum menjawab. Coba lagi; kode yang sama dipakai, tidak ditagih dua kali.", { reason: "qris_retry" });
    }
    await fail("charge_refused");
    captureServerError(error, { service: "counter", tags: { area: "payments", payment_id: paymentId } });
    throw new CounterError("unprocessable", "Gateway pembayaran menolak membuat kode QRIS. Pakai cara bayar lain.", { reason: "qris_charge_failed" });
  }
}

/** Checks a counter QRIS with the gateway (at most every few seconds) and answers it as it stands. */
export async function checkCounterQris(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, paymentId: string, deps: CounterQrisDeps = {}, now = new Date()) {
  const row = await findCounterQris(db, device, paymentId);
  if (!row) throw notFound("Pembayaran QRIS");
  if (row.status === "pending") {
    const claimed = await db
      .updateTable("payments")
      .set({ status_checked_at: now })
      .where("id", "=", row.id)
      .where((eb) => eb.or([eb("status_checked_at", "is", null), eb("status_checked_at", "<=", new Date(now.getTime() - CHECK_INTERVAL_MS))]))
      .executeTakeFirst();
    if (Number(claimed.numUpdatedRows) > 0) {
      try {
        const gateway = await loadGatewayById(db, device.merchantId, row.integration_id!, deps.providerFactory ?? defaultProviderFactory);
        if (gateway) await syncCounterQris(db, gateway, device.merchantId, row.id, "status_check", now);
      } catch (error) {
        // The counter keeps showing "menunggu"; the next check or the notification tries again.
        if (!(error instanceof PaymentProviderError && error.retryable)) captureServerError(error, { service: "counter", tags: { area: "payments", payment_id: row.id } });
      }
    }
  }
  return answer(db, device, actor, paymentId, now);
}

/**
 * Cancels a counter QRIS the guest did not pay: the gateway is asked to cancel, and its answer is
 * applied, so a QR paid a moment ago is recorded as paid rather than cancelled. A QR the gateway
 * never made, or one it still reports open, ends here; a settlement that still arrives later is
 * flagged for a refund.
 */
export async function cancelCounterQris(db: Kysely<DB>, device: CounterDevice, actor: CounterActor, paymentId: string, deps: CounterQrisDeps = {}, now = new Date()) {
  requirePermission(actor, "payment.take");
  const row = await findCounterQris(db, device, paymentId);
  if (!row) throw notFound("Pembayaran QRIS");
  if (row.status === "pending") {
    const gateway = await loadGatewayById(db, device.merchantId, row.integration_id!, deps.providerFactory ?? defaultProviderFactory);
    if (gateway) {
      let status: ProviderPaymentStatus;
      try {
        status = gateway.provider.cancel ? await gateway.provider.cancel(row.id) : await gateway.provider.getStatus(row.id);
      } catch (error) {
        if (error instanceof PaymentProviderError && error.retryable) {
          throw new CounterError("unavailable", "Gateway pembayaran belum menjawab, jadi QRIS belum dibatalkan. Coba lagi.", { reason: "qris_retry" });
        }
        throw error;
      }
      await applyCounterQrisStatus(db, device.merchantId, row.id, status, "status_check", now);
    }
    await db
      .updateTable("payments")
      .set({ status: "cancelled", provider_status: "servana:cancelled_at_counter", status_checked_at: now })
      .where("id", "=", row.id)
      .where("status", "=", "pending")
      .execute();
  }
  return answer(db, device, actor, paymentId, now);
}

/** Asks the gateway for a counter QRIS's status and applies it. */
export async function syncCounterQris(db: Kysely<DB>, gateway: PaymentGateway, merchantId: string, paymentId: string, source: "notification" | "status_check", now = new Date()) {
  const status = await gateway.provider.getStatus(paymentId);
  return applyCounterQrisStatus(db, merchantId, paymentId, status, source, now);
}

/** The device and cashier a counter QRIS was taken by, to settle the bill as they would have. */
async function contextFor(trx: Db, payment: { device_id: string | null; received_by: string | null }, now: Date): Promise<CounterContext> {
  // Any state: a device switched off since still took this payment.
  const device = await trx
    .selectFrom("ordering_devices as d")
    .innerJoin("stores as s", "s.id", "d.store_id")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .select(["d.id", "d.code", "d.name", "s.id as storeId", "s.code as storeCode", "s.name as storeName", "s.timezone", "m.id as merchantId", "m.slug as merchantSlug", "m.name as merchantName"])
    .where("d.id", "=", payment.device_id!)
    .executeTakeFirstOrThrow();
  const actor = payment.received_by ? await loadActor(trx, device, { membershipId: payment.received_by }) : null;
  return {
    db: trx,
    device,
    actor: actor
      ? { ...actor, sessionId: null }
      : { sessionId: null, membershipId: payment.received_by ?? "", userId: "", fullName: "Kasir", email: "", roleName: "", permissions: new Set() },
    now,
    at: now,
    offline: false,
    orderBaseUrl: null,
  };
}

/**
 * Applies a verified gateway status to a counter QRIS, under the bill's locks (the counter's lock key,
 * then the order or bill row, then the payment row). Paid needs the exact amount and a transaction id
 * no other payment of the gateway holds.
 */
async function applyCounterQrisStatus(
  db: Kysely<DB>,
  merchantId: string,
  paymentId: string,
  status: ProviderPaymentStatus,
  source: "notification" | "status_check",
  now = new Date(),
): Promise<CounterQrisOutcome> {
  if (status.providerPaymentId !== paymentId) throw new Error(`status for ${status.providerPaymentId} applied to payment ${paymentId}`);
  // Set inside the transaction when this status cleared the bill; its receipt is queued after commit.
  const cleared: { bill: { payment: { id: string; device_id: string | null; received_by: string | null }; target: Target } | null } = { bill: null };
  const outcome = await db.transaction().execute(async (trx): Promise<CounterQrisOutcome> => {
    const first = await trx
      .selectFrom("payments as p")
      .innerJoin("integrations as i", "i.id", "p.integration_id")
      .select(["p.order_id", "p.table_session_id"])
      .where("p.id", "=", paymentId)
      .where("i.merchant_id", "=", merchantId)
      .where("p.device_id", "is not", null)
      .executeTakeFirstOrThrow();
    const target = targetOf(first);
    await lockKey(trx, `${target.kind}:${target.id}`);
    const bill =
      target.kind === "order"
        ? await trx
            .selectFrom("orders")
            .select(["store_id", "grand_total", sql<boolean>`status NOT IN ('cancelled','expired')`.as("open")])
            .where("id", "=", target.id)
            .where("merchant_id", "=", merchantId)
            .forUpdate()
            .executeTakeFirstOrThrow()
        : await trx
            .selectFrom("table_sessions")
            .select(["store_id", "grand_total", sql<boolean>`status IN ('open','bill_requested')`.as("open")])
            .where("id", "=", target.id)
            .forUpdate()
            .executeTakeFirstOrThrow();
    const payment = await trx
      .selectFrom("payments")
      .select(["id", "status", "amount", "integration_id", "expires_at", "shift_id", "device_id", "received_by"])
      .where("id", "=", paymentId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const provider = { provider_status: status.rawStatus, provider_fraud_status: status.fraudStatus, provider_payment_type: status.paymentType, status_checked_at: now };

    if (status.state === "paid") {
      if (payment.status === "paid") return "unchanged";
      const amount = Number(payment.amount);
      if (status.grossAmountRupiah !== amount || !status.transactionId) {
        captureServerError(new Error("counter QRIS amount or transaction does not match"), { service: "counter", tags: { area: "payments", payment_id: payment.id, gateway_amount: status.grossAmountRupiah ?? "none", amount } });
        return "rejected_mismatch";
      }
      const taken = await trx
        .selectFrom("payments")
        .select("id")
        .where("integration_id", "=", payment.integration_id)
        .where("provider_transaction_id", "=", status.transactionId)
        .where("id", "!=", payment.id)
        .executeTakeFirst();
      if (taken) {
        captureServerError(new Error("gateway transaction already applied to another payment"), { service: "counter", tags: { area: "payments", payment_id: payment.id, other_payment_id: taken.id } });
        return "rejected_mismatch";
      }
      const wasPending = payment.status === "pending";
      await trx
        .updateTable("payments")
        // The same `now` as orders.paid_at in settle() below (contextFor's `at`); receiptOutcome relies on it.
        .set({ ...provider, status: "paid", paid_at: now, provider_transaction_id: status.transactionId, verified_via: source })
        .where("id", "=", payment.id)
        .execute();
      // Money the bill cannot keep goes back to the guest: staff see it in Studio (Pembayaran > Refund menunggu).
      const flagRefund = async (refundAmount: number, reason: string) => {
        await trx
          .insertInto("refunds")
          .values({ order_id: target.kind === "order" ? target.id : null, table_session_id: target.kind === "session" ? target.id : null, payment_id: payment.id, amount: refundAmount, reason, status: "pending", created_at: now })
          .execute();
        captureServerError(new Error("counter QRIS needs a refund"), { service: "counter", tags: { area: "payments", payment_id: payment.id, refund_rupiah: refundAmount } });
      };
      if (!wasPending) {
        await flagRefund(amount, "QRIS di kasir dibayar setelah kodenya dibatalkan atau kedaluwarsa; kembalikan ke tamu.");
        return "needs_refund";
      }
      if (!bill.open) {
        await flagRefund(amount, "QRIS di kasir dibayar setelah tagihannya ditutup atau dibatalkan; kembalikan ke tamu.");
        return "needs_refund";
      }
      const others = await trx
        .selectFrom("payments")
        .select(keptAmount("payments").as("kept"))
        .where(target.kind === "order" ? "order_id" : "table_session_id", "=", target.id)
        .where("status", "=", "paid")
        .where("id", "!=", payment.id)
        .execute();
      const otherPaid = others.reduce((sum, row) => sum + Math.max(0, Number(row.kept)), 0);
      const outstanding = Number(bill.grand_total) - otherPaid;
      if (outstanding <= 0) {
        await flagRefund(amount, "Tagihan sudah lunas dengan cara lain sebelum QRIS ini dibayar; kembalikan ke tamu.");
        return "needs_refund";
      }
      if (amount > outstanding) await flagRefund(amount - outstanding, "QRIS di kasir melebihi sisa tagihan; kelebihannya dikembalikan.");
      if (amount >= outstanding) {
        await settle(await contextFor(trx, payment, now), target);
        cleared.bill = { payment, target };
      }
      const shift = payment.shift_id ? await trx.selectFrom("cashier_shifts").select("status").where("id", "=", payment.shift_id).executeTakeFirst() : undefined;
      if (shift?.status === "closed") await recountClosedShift(trx, bill.store_id, payment.shift_id!, merchantId);
      return "paid";
    }

    if (payment.status !== "pending") {
      await trx.updateTable("payments").set({ status_checked_at: now }).where("id", "=", payment.id).execute();
      return "unchanged";
    }
    const expiresAt = payment.expires_at ? new Date(payment.expires_at).getTime() : null;
    const due = expiresAt !== null && now.getTime() >= expiresAt;
    const overdue = expiresAt !== null && now.getTime() >= expiresAt + EXPIRY_GRACE_MS;
    const ended =
      status.state === "failed"
        ? "failed"
        : status.state === "cancelled"
          ? "cancelled"
          : status.state === "expired" || (status.state === "not_found" && due) || (status.state === "pending" && overdue)
            ? "expired"
            : null;
    if (!ended) {
      await trx.updateTable("payments").set(provider).where("id", "=", payment.id).execute();
      return status.state === "review" ? "needs_review" : "pending";
    }
    await trx.updateTable("payments").set({ ...provider, status: ended }).where("id", "=", payment.id).execute();
    return "ended";
  });
  // Only the request that moved the payment to paid gets here with it, so the receipt is queued once.
  if (cleared.bill) await printClearedBill(db, cleared.bill.payment, cleared.bill.target, now);
  return outcome;
}

/** Ends counter QRIS past their time after one last check with the gateway. Runs with the online payments sweep. */
export async function sweepCounterQris(db: Kysely<DB>, deps: CounterQrisDeps = {}, now = new Date(), limit = 50) {
  const due = await db
    .selectFrom("payments as p")
    .innerJoin("integrations as i", "i.id", "p.integration_id")
    .select(["p.id", "p.integration_id", "p.expires_at", "i.merchant_id"])
    .where("p.status", "=", "pending")
    .where("p.device_id", "is not", null)
    .where("p.expires_at", "<=", now)
    .orderBy("p.expires_at")
    .limit(limit)
    .execute();
  const report = { checked: 0, ended: 0, paid: 0, failed: 0 };
  for (const row of due) {
    try {
      const gateway = await loadGatewayById(db, row.merchant_id, row.integration_id!, deps.providerFactory ?? defaultProviderFactory);
      if (!gateway) {
        if (now.getTime() >= new Date(row.expires_at!).getTime() + EXPIRY_GRACE_MS) {
          await db.updateTable("payments").set({ status: "expired", provider_status: "servana:gateway_unavailable", status_checked_at: now }).where("id", "=", row.id).where("status", "=", "pending").execute();
          report.ended += 1;
        }
        continue;
      }
      report.checked += 1;
      const outcome = await syncCounterQris(db, gateway, row.merchant_id, row.id, "status_check", now);
      if (outcome === "paid") report.paid += 1;
      if (outcome === "ended") report.ended += 1;
    } catch (error) {
      report.failed += 1;
      console.error(`counter QRIS ${row.id} could not be checked for expiry`, error);
    }
  }
  return report;
}

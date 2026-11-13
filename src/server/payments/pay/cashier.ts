import { sql, type Kysely, type Transaction } from "kysely";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import type { DB } from "@/server/db/types";
import { captureServerMessage } from "@/server/telemetry/posthog";
import { PayPaymentProvider, fetchPayTransport } from "./client";
import { keptAmount } from "../settlement";
import { payConfigFromEnv } from "./config";

/*
 * Cash and EDC taken at Counter, recorded in Servana Pay (PAY-09d, R-PB9-01/02/06). Counter keeps its own
 * payment as the till's truth, so the till works offline and while Pay is down; for a merchant on Pay it
 * also writes a `pay_cashier_records` row in the same transaction, and `sendCashierRecords` (the payments
 * tick) turns each row into a Pay `cashier` payment plus its confirmation. Pay's keys come from our payment
 * id, so a retry, or two ticks at once, records the money once.
 */

type Db = Kysely<DB> | Transaction<DB>;

const MAX_ATTEMPTS = 12;
/** Each row may cost three calls to Pay, so a tick takes few rows and stops after this long: a hung Pay cannot hold the minute tick. */
const BATCH = 10;
const TIME_BUDGET_MS = 45_000;
const CALL_TIMEOUT_MS = 8_000;
/** Wait before the next try, growing from a minute to an hour. */
export const retryDelayMs = (attempts: number) =>
  Math.min(60 * 60_000, 60_000 * 2 ** Math.max(0, attempts - 1));

/** Called with the Counter payment, in its transaction. Only merchants whose payment gateway is Servana Pay get a row. */
export async function queueCashierRecord(
  db: Db,
  input: {
    paymentId: string;
    merchantId: string;
    storeId: string;
    amount: number;
    confirmedBy: string | null;
    now: Date;
  },
): Promise<boolean> {
  const onPay = await db
    .selectFrom("integrations")
    .select("id")
    .where("merchant_id", "=", input.merchantId)
    .where("store_id", "is", null)
    .where("provider_code", "=", "servana_pay")
    .where("status", "=", "active")
    .executeTakeFirst();
  if (!onPay) return false;
  await db
    .insertInto("pay_cashier_records")
    .values({
      payment_id: input.paymentId,
      merchant_id: input.merchantId,
      store_id: input.storeId,
      amount: input.amount,
      confirmed_by: input.confirmedBy,
      next_attempt_at: input.now,
      created_at: input.now,
    })
    .onConflict((oc) => oc.column("payment_id").doNothing())
    .execute();
  return true;
}

export interface CashierSendReport {
  /** Refunds told to Pay after the money was recorded there (PAY-09e). */
  refunded?: number;
  checked: number;
  done: number;
  retry: number;
  failed: number;
  skipped: number;
}

export type CashierRecorder = Pick<
  PayPaymentProvider,
  "recordCashierPayment" | "refundCashierPayment"
>;

/** Sends the due rows to Pay, a few at a time. A row that Pay refuses for good, or that keeps failing, is marked `failed` and reported. */
export async function sendCashierRecords(
  db: Kysely<DB>,
  deps: { recorder?: (merchantId: string) => CashierRecorder | null } = {},
  now: Date = new Date(),
  limit = BATCH,
): Promise<CashierSendReport> {
  const config = payConfigFromEnv();
  const recorder =
    deps.recorder ??
    ((merchantId: string) =>
      config
        ? new PayPaymentProvider(
            config,
            merchantId,
            fetchPayTransport(CALL_TIMEOUT_MS),
          )
        : null);
  const report: CashierSendReport = {
    checked: 0,
    done: 0,
    retry: 0,
    failed: 0,
    skipped: 0,
  };
  // A server that cannot reach Pay leaves the rows alone: they wait, untouched, until it can.
  if (!deps.recorder && !config) return report;
  const started = Date.now();
  const due = await db
    .selectFrom("pay_cashier_records")
    .selectAll()
    .where("status", "=", "pending")
    .where("next_attempt_at", "<=", now)
    .orderBy("created_at")
    .limit(limit)
    .execute();
  for (const row of due) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    // Claim the row for this tick: another tick that reads it a moment later finds its next try in the future.
    const claimed = await db
      .updateTable("pay_cashier_records")
      .set({ next_attempt_at: new Date(now.getTime() + 5 * 60_000) })
      .where("payment_id", "=", row.payment_id)
      .where("status", "=", "pending")
      .where("next_attempt_at", "=", row.next_attempt_at)
      .executeTakeFirst();
    if (!Number(claimed.numUpdatedRows)) continue;
    report.checked += 1;
    // Money voided or refunded at the till before this job came to it is not sent; a part refund sends what is kept.
    const held = await db
      .selectFrom("payments")
      .select(keptAmount("payments").as("kept"))
      .where("id", "=", row.payment_id)
      .executeTakeFirst();
    const amount = Math.min(Number(held?.kept ?? 0), Number(row.amount));
    if (amount <= 0) {
      await db
        .updateTable("pay_cashier_records")
        .set({ status: "skipped", last_error: "payment keeps no money" })
        .where("payment_id", "=", row.payment_id)
        .execute();
      report.skipped += 1;
      continue;
    }
    const pay = recorder(row.merchant_id);
    if (!pay) {
      report.retry += 1;
      continue;
    }
    try {
      const status = await pay.recordCashierPayment({
        paymentId: row.payment_id,
        storeId: row.store_id,
        amountRupiah: amount,
        confirmedBy: row.confirmed_by,
      });
      if (status !== "paid")
        throw new PaymentProviderError(
          `Servana Pay answered ${status}, not paid`,
          false,
        );
      await db
        .updateTable("pay_cashier_records")
        .set({
          status: "done",
          done_at: now,
          last_error: null,
          sent_amount: amount,
        })
        .where("payment_id", "=", row.payment_id)
        .execute();
      report.done += 1;
    } catch (error) {
      const attempts = row.attempts + 1;
      const retryable =
        error instanceof PaymentProviderError ? error.retryable : true;
      const message = (
        error instanceof Error ? error.message : "unknown"
      ).slice(0, 300);
      const giveUp = !retryable || attempts >= MAX_ATTEMPTS;
      await db
        .updateTable("pay_cashier_records")
        .set({
          attempts,
          last_error: message,
          ...(giveUp
            ? { status: "failed" }
            : {
                next_attempt_at: new Date(
                  now.getTime() + retryDelayMs(attempts),
                ),
              }),
        })
        .where("payment_id", "=", row.payment_id)
        .execute();
      if (giveUp) {
        report.failed += 1;
        captureServerMessage(
          "Counter cash payment could not be recorded in Servana Pay",
          {
            service: "order",
            tags: { area: "payments", payment_id: row.payment_id },
            extra: { attempts, error: message },
          },
        );
      } else report.retry += 1;
    }
  }
  report.refunded = await sendCashierRefunds(db, recorder, now, started);
  return report;
}

/**
 * Money that went back at the till after Pay recorded it (PAY-09e): for each recorded payment, the part it no
 * longer keeps, less what Pay was already told, is refunded in Pay. A failure waits and tries again; it never
 * touches the till's own refund.
 */
async function sendCashierRefunds(
  db: Kysely<DB>,
  recorder: (merchantId: string) => CashierRecorder | null,
  now: Date,
  started: number,
): Promise<number> {
  const rows = await db
    .selectFrom("pay_cashier_records as c")
    .innerJoin("payments as p", "p.id", "c.payment_id")
    .select([
      "c.payment_id",
      "c.merchant_id",
      "c.sent_amount",
      "c.pay_refunded",
      "c.refund_attempts",
      keptAmount("p").as("kept"),
    ])
    .where("c.status", "=", "done")
    .where("c.refund_next_attempt_at", "<=", now)
    .where("c.pay_refunded", "<", (eb) => eb.ref("c.sent_amount"))
    .where(
      sql<boolean>`exists (select 1 from refunds r where r.payment_id = c.payment_id and r.status <> 'failed')`,
    )
    .orderBy("c.refund_next_attempt_at")
    .limit(BATCH)
    .execute();
  let sent = 0;
  for (const row of rows) {
    if (Date.now() - started > TIME_BUDGET_MS) break;
    const sentAmount = Number(row.sent_amount);
    const target = sentAmount - Math.min(sentAmount, Number(row.kept));
    const delta = target - Number(row.pay_refunded);
    if (delta <= 0) continue;
    const pay = recorder(row.merchant_id);
    if (!pay) continue;
    try {
      await pay.refundCashierPayment({
        paymentId: row.payment_id,
        amountRupiah: delta,
        refundedTotal: target,
      });
      await db
        .updateTable("pay_cashier_records")
        .set({ pay_refunded: target, refund_attempts: 0, refund_error: null })
        .where("payment_id", "=", row.payment_id)
        // A tick that ran at the same time may have written a higher total: it is never moved back.
        .where("pay_refunded", "<", String(target))
        .execute();
      sent += 1;
    } catch (error) {
      const attempts = row.refund_attempts + 1;
      const message = (
        error instanceof Error ? error.message : "unknown"
      ).slice(0, 300);
      await db
        .updateTable("pay_cashier_records")
        .set({
          refund_attempts: attempts,
          refund_error: message,
          refund_next_attempt_at: new Date(
            now.getTime() + retryDelayMs(attempts),
          ),
        })
        .where("payment_id", "=", row.payment_id)
        .execute();
      if (attempts >= MAX_ATTEMPTS && attempts % MAX_ATTEMPTS === 0)
        captureServerMessage(
          "Counter cash refund could not be told to Servana Pay",
          {
            service: "order",
            tags: { area: "payments", payment_id: row.payment_id },
            extra: { attempts, error: message },
          },
        );
    }
  }
  return sent;
}

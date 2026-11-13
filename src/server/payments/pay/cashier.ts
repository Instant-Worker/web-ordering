import type { Kysely, Transaction } from "kysely";
import { PaymentProviderError } from "@/lib/integrations/payment-provider";
import type { DB } from "@/server/db/types";
import { captureServerMessage } from "@/server/telemetry/posthog";
import { PayPaymentProvider, fetchPayTransport } from "./client";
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
  checked: number;
  done: number;
  retry: number;
  failed: number;
}

export type CashierRecorder = Pick<PayPaymentProvider, "recordCashierPayment">;

/** Sends the due rows to Pay, a few at a time. A row that Pay refuses for good, or that keeps failing, is marked `failed` and reported. */
export async function sendCashierRecords(
  db: Kysely<DB>,
  deps: { recorder?: (merchantId: string) => CashierRecorder | null } = {},
  now: Date = new Date(),
  limit = 25,
): Promise<CashierSendReport> {
  const config = payConfigFromEnv();
  const recorder =
    deps.recorder ??
    ((merchantId: string) =>
      config
        ? new PayPaymentProvider(config, merchantId, fetchPayTransport())
        : null);
  const report: CashierSendReport = {
    checked: 0,
    done: 0,
    retry: 0,
    failed: 0,
  };
  const due = await db
    .selectFrom("pay_cashier_records")
    .selectAll()
    .where("status", "=", "pending")
    .where("next_attempt_at", "<=", now)
    .orderBy("created_at")
    .limit(limit)
    .execute();
  for (const row of due) {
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
    const pay = recorder(row.merchant_id);
    // This server cannot reach Pay (no setup): leave the row for when it can; it is not the row's fault.
    if (!pay) {
      await db
        .updateTable("pay_cashier_records")
        .set({ next_attempt_at: new Date(now.getTime() + 60_000) })
        .where("payment_id", "=", row.payment_id)
        .execute();
      report.retry += 1;
      continue;
    }
    try {
      const status = await pay.recordCashierPayment({
        paymentId: row.payment_id,
        storeId: row.store_id,
        amountRupiah: Number(row.amount),
        confirmedBy: row.confirmed_by,
      });
      if (status !== "paid")
        throw new PaymentProviderError(
          `Servana Pay answered ${status}, not paid`,
          false,
        );
      await db
        .updateTable("pay_cashier_records")
        .set({ status: "done", done_at: now, last_error: null })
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
  return report;
}

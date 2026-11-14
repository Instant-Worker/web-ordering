import "server-only";
import type { Kysely } from "kysely";
import { PaymentProviderError, type RefundResult } from "@/lib/integrations/payment-provider";
import type { DB } from "@/server/db/types";
import { captureServerError, captureServerMessage } from "@/server/telemetry/posthog";
import { defaultProviderFactory, loadGatewayById, type PaymentGateway, type ProviderFactory } from "./gateway";

/*
 * A late payment for an order its own payment ended goes back to the guest through the gateway (#489
 * option B, owner 20 Okt 2026, ADR-074): the order is never revived, since the guest was told the
 * payment failed and may have ordered again. online.ts writes the pending `refunds` row in the
 * transaction that records the payment; this runs after that commits, so no gateway call happens
 * under the order's locks.
 *
 * One attempt per refund: `auto_attempted_at` is claimed with a conditional update, so a resend, a
 * status check or a second process never calls the gateway twice. The refund row's id is the
 * gateway's idempotency key. Whatever the gateway answers is kept, redacted, in `provider_response`.
 * When the gateway refuses, cannot refund, or does not answer, the row stays `pending` in Studio's
 * Refund menunggu with the reason added, for staff to return by hand.
 */

export type AutoRefundOutcome = "refunded" | "cancelled" | "manual" | "skipped";

const BY_HAND = "Kembalikan lewat dashboard gateway.";
/** What a refund the gateway never answered says in its reason: the mark `retryUnansweredRefunds` looks for. */
const NO_ANSWER = "Refund otomatis tidak dijawab gateway.";
/** An unanswered refund is tried again this long after the last attempt, and no longer than an hour after it was written. */
const RETRY_AFTER_MS = 5 * 60_000;
const RETRY_UNTIL_MS = 60 * 60_000;

/** The words added to the refund's reason when staff must act, shown in Studio. */
function manualRefundNote(kind: "refused" | "unsupported" | "no_answer", message?: string | null): string {
  if (kind === "unsupported") return `Gateway ini tidak bisa refund otomatis. ${BY_HAND}`;
  if (kind === "refused") return `Refund otomatis ditolak gateway${message ? ` (${message.slice(0, 200)})` : ""}. ${BY_HAND}`;
  // The gateway may have refunded and only the answer was lost: returning it again by hand would pay twice.
  return `${NO_ANSWER} Cek dulu di dashboard gateway apakah dananya sudah kembali sebelum mengembalikan manual.`;
}

export async function refundThroughGateway(db: Kysely<DB>, gateway: PaymentGateway, refundId: string, now: Date = new Date()): Promise<AutoRefundOutcome> {
  const claimed = await db
    .updateTable("refunds")
    .set({ auto_attempted_at: now })
    .where("id", "=", refundId)
    .where("status", "=", "pending")
    .where("auto_attempted_at", "is", null)
    .returning(["id", "payment_id", "amount", "reason"])
    .executeTakeFirst();
  if (!claimed) return "skipped";

  const keepPending = async (note: string, raw: unknown) => {
    await db
      .updateTable("refunds")
      .set({ reason: `${claimed.reason} ${note}`, provider_response: raw === undefined ? null : JSON.stringify(raw) })
      .where("id", "=", claimed.id)
      .where("status", "=", "pending")
      .execute();
    captureServerMessage("automatic refund left for staff", { service: "order", tags: { area: "payments", refund_id: claimed.id, payment_id: claimed.payment_id } });
    return "manual" as const;
  };

  const provider = gateway.provider;
  if (!provider.refund) return keepPending(manualRefundNote("unsupported"), undefined);
  let result: RefundResult;
  try {
    result = await provider.refund({ providerPaymentId: claimed.payment_id, amountRupiah: Number(claimed.amount), reason: claimed.reason, idempotencyKey: claimed.id });
  } catch (error) {
    if (error instanceof PaymentProviderError && !error.retryable) return keepPending(manualRefundNote("refused", error.message), error.detail ?? null);
    if (!(error instanceof PaymentProviderError)) captureServerError(error, { service: "order", tags: { area: "payments", refund_id: claimed.id } });
    return keepPending(manualRefundNote("no_answer"), error instanceof PaymentProviderError ? (error.detail ?? null) : null);
  }
  if (result.outcome === "refused") return keepPending(manualRefundNote("refused", result.message), result.raw);
  await db
    .updateTable("refunds")
    .set({ status: "succeeded", completed_at: now, provider_ref: result.providerRef, provider_response: JSON.stringify(result.raw ?? null) })
    .where("id", "=", claimed.id)
    .where("status", "=", "pending")
    .execute();
  return result.outcome;
}

/**
 * Asks again for a refund whose answer was lost. Safe: the refund row's id is the gateway's idempotency key, so a refund
 * the gateway already made comes back as that one, never a second one. The "no answer" note is taken off the reason and
 * the claim is released in one conditional update, so two sweeps cannot both retry it; a refund still unanswered an hour
 * after it was written is left to staff, with the note on it.
 */
export async function retryUnansweredRefunds(db: Kysely<DB>, deps: { providerFactory?: ProviderFactory } = {}, now: Date = new Date(), limit = 20) {
  const due = await db
    .selectFrom("refunds as r")
    .innerJoin("payments as p", "p.id", "r.payment_id")
    .innerJoin("orders as o", "o.id", "p.order_id")
    .select(["r.id", "r.reason", "p.integration_id", "o.merchant_id"])
    .where("r.status", "=", "pending")
    .where("p.integration_id", "is not", null)
    .where("r.auto_attempted_at", "<=", new Date(now.getTime() - RETRY_AFTER_MS))
    .where("r.created_at", ">", new Date(now.getTime() - RETRY_UNTIL_MS))
    .where("r.reason", "like", `%${NO_ANSWER}%`)
    .orderBy("r.auto_attempted_at")
    .limit(limit)
    .execute();
  const report = { checked: 0, refunded: 0, failed: 0 };
  for (const row of due) {
    try {
      const gateway = await loadGatewayById(db, row.merchant_id, row.integration_id!, deps.providerFactory ?? defaultProviderFactory);
      if (!gateway) continue;
      const released = await db
        .updateTable("refunds")
        .set({ auto_attempted_at: null, reason: row.reason.split(` ${NO_ANSWER}`)[0] })
        .where("id", "=", row.id)
        .where("status", "=", "pending")
        .where("reason", "=", row.reason)
        .executeTakeFirst();
      if (Number(released.numUpdatedRows) !== 1) continue;
      report.checked += 1;
      if ((await refundThroughGateway(db, gateway, row.id, now)) === "refunded") report.refunded += 1;
    } catch (error) {
      report.failed += 1;
      captureServerError(error, { service: "order", tags: { area: "payments", refund_id: row.id } });
    }
  }
  return report;
}

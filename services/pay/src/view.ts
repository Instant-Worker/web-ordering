import type { Selectable } from "kysely";
import type { Attempts, Payments, Refunds } from "./db-types.ts";
import { reasonText } from "./reasons.ts";
import type { CancelReason } from "./state.ts";

type PaymentRow = Selectable<Payments>;
type AttemptRow = Selectable<Attempts>;
type RefundRow = Selectable<Refunds>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function refundView(r: RefundRow) {
  return { refund_id: r.refund_id, payment_id: r.payment_id, amount: r.amount, status: r.status, automatic: r.automatic, reason: r.reason, mode: r.mode };
}

/** The reason of a cancelled or expired payment, as code and as the sentence staff and guests see. */
export function reasonOf(p: PaymentRow): { reason: CancelReason; reason_text: string } | null {
  if (!p.cancel_reason) return null;
  const detail = (p.cancel_detail ?? {}) as { paid_at?: string };
  const reason = p.cancel_reason as CancelReason;
  return { reason, reason_text: reasonText(reason, { paidAt: detail.paid_at ? new Date(detail.paid_at) : null, expiresAt: p.expires_at }) };
}

/** The API shape of a payment (openapi.yaml, Payment). `now` decides the `grace` substatus. */
export function paymentView(p: PaymentRow, attempts: AttemptRow[], refunds: RefundRow[], now: Date) {
  const open = attempts.filter((a) => a.status === "created" || a.status === "requires_action" || a.status === "pending").at(-1);
  const shown = open ?? attempts.at(-1);
  const reason = reasonOf(p);
  const inGrace = (p.status === "pending" || p.status === "created") && now.getTime() > p.expires_at.getTime();
  return {
    payment_id: p.payment_id,
    merchant_id: p.merchant_id,
    store_id: p.store_id,
    reference: p.reference,
    amount: p.amount,
    // What the gateway took, once it has: the cap of a refund (an overpayment can go back).
    paid_amount: attempts.find((a) => a.status === "succeeded")?.paid_amount ?? null,
    currency: p.currency,
    method: p.method,
    status: p.status,
    substatus: inGrace ? "grace" : p.substatus,
    version: p.version,
    livemode: p.livemode,
    created_at: p.created_at.toISOString(),
    expires_at: p.expires_at.toISOString(),
    accept_until: p.accept_until.toISOString(),
    paid_at: iso(p.paid_at),
    cancel_reason: reason?.reason ?? null,
    cancel_reason_text: reason?.reason_text ?? null,
    instruction: shown?.instruction ?? null,
    refunds: refunds.map(refundView),
  };
}

/** The payment as an event carries it: a snapshot at that moment, plus what the event adds. */
export function eventData(p: PaymentRow, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    payment_id: p.payment_id,
    reference: p.reference,
    status: p.status,
    version: p.version,
    amount: p.amount,
    currency: p.currency,
    method: p.method,
    paid_at: iso(p.paid_at),
    expires_at: p.expires_at.toISOString(),
    ...extra,
  };
}

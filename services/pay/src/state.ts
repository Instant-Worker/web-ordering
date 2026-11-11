/*
 * The payment state machine and the one rule that decides what a confirmation from a gateway means
 * (docs/prd/payment-service.md sections 7.1 and 8.4, PAY-D14). Pure: no database, no clock.
 */

export type PaymentStatus = "created" | "pending" | "paid" | "partially_refunded" | "refunded" | "failed" | "expired" | "cancelled";
export type AttemptStatus = "created" | "requires_action" | "pending" | "succeeded" | "failed" | "expired" | "cancelled";
export type CancelReason =
  | "expired_unpaid"
  | "late_payment"
  | "duplicate_payment"
  | "underpaid"
  | "client_cancelled"
  | "staff_cancelled"
  | "provider_cancelled"
  | "replaced_by_other_attempt";

const PAYMENT_TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> = {
  created: ["pending", "failed", "expired", "cancelled"],
  pending: ["paid", "failed", "expired", "cancelled"],
  failed: ["pending", "paid", "expired", "cancelled"],
  // A payment the sweeper expired is still paid when the gateway proves it was paid before expires_at.
  expired: ["paid", "cancelled"],
  paid: ["partially_refunded", "refunded"],
  partially_refunded: ["partially_refunded", "refunded"],
  refunded: [],
  cancelled: [],
};

const ATTEMPT_TRANSITIONS: Record<AttemptStatus, AttemptStatus[]> = {
  created: ["requires_action", "pending", "succeeded", "failed", "cancelled"],
  requires_action: ["pending", "succeeded", "failed", "expired", "cancelled"],
  pending: ["succeeded", "failed", "expired", "cancelled"],
  succeeded: [],
  // A gateway that once said "failed" can still prove the money arrived (the payment table allows failed -> paid too).
  failed: ["succeeded"],
  // Expired by the sweeper, then proven paid on time by the gateway (see PAYMENT_TRANSITIONS.expired).
  expired: ["succeeded"],
  cancelled: [],
};

export function canMovePayment(from: PaymentStatus, to: PaymentStatus): boolean {
  return PAYMENT_TRANSITIONS[from].includes(to);
}

export function canMoveAttempt(from: AttemptStatus, to: AttemptStatus): boolean {
  return ATTEMPT_TRANSITIONS[from].includes(to);
}

/** Throws on a move the machine does not allow: a backward move is a bug, never silently applied. */
export function assertPaymentMove(from: PaymentStatus, to: PaymentStatus): void {
  if (!canMovePayment(from, to)) throw new Error(`Illegal payment transition ${from} -> ${to}`);
}

export function assertAttemptMove(from: AttemptStatus, to: AttemptStatus): void {
  if (!canMoveAttempt(from, to)) throw new Error(`Illegal attempt transition ${from} -> ${to}`);
}

export interface PaymentFacts {
  status: PaymentStatus;
  amount: number;
  expiresAt: Date;
  acceptUntil: Date;
}

export interface Confirmation {
  /** What the gateway says arrived. */
  paidAmount: number;
  /** The gateway's own payment time, when it gives one we trust; null otherwise. */
  paidAt: Date | null;
  /** Pay's own clock: the only clock that decides (section 8.4). */
  now: Date;
}

export type Decision =
  | { kind: "accept"; withinGrace: boolean; overpaid: number }
  | { kind: "auto_cancel"; reason: "late_payment" | "underpaid" | "duplicate_payment"; refundAmount: number };

/**
 * What a confirmed payment means for a payment, in this order:
 * 1. the payment is already paid: a second payment, refunded in full (duplicate_payment);
 * 2. it is too late (after accept_until, or the payment was cancelled): refunded in full (late_payment),
 *    unless the gateway's trusted payment time is before expires_at and the payment only expired;
 * 3. it is less than the amount: refunded in full (underpaid);
 * 4. otherwise it is accepted; an overpayment is accepted and the excess is recorded.
 */
export function decideConfirmation(p: PaymentFacts, c: Confirmation): Decision {
  if (p.status === "paid" || p.status === "partially_refunded" || p.status === "refunded") {
    return { kind: "auto_cancel", reason: "duplicate_payment", refundAmount: c.paidAmount };
  }
  const open = p.status === "created" || p.status === "pending" || p.status === "failed";
  const provedOnTime = c.paidAt !== null && c.paidAt.getTime() <= p.expiresAt.getTime();
  const timely = (open && c.now.getTime() <= p.acceptUntil.getTime()) || (p.status === "expired" && provedOnTime);
  if (!timely) return { kind: "auto_cancel", reason: "late_payment", refundAmount: c.paidAmount };
  if (c.paidAmount < p.amount) return { kind: "auto_cancel", reason: "underpaid", refundAmount: c.paidAmount };
  const paidAt = c.paidAt ?? c.now;
  return { kind: "accept", withinGrace: paidAt.getTime() > p.expiresAt.getTime(), overpaid: c.paidAmount - p.amount };
}

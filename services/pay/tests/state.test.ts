import { describe, expect, it } from "vitest";
import { assertPaymentMove, canMoveAttempt, canMovePayment, decideConfirmation, type PaymentFacts, type PaymentStatus } from "../src/state.ts";

const t = (s: string) => new Date(`2026-11-10T${s}Z`);
const expiresAt = t("12:15:00");
const acceptUntil = t("12:18:00");
const facts = (status: PaymentStatus, over: Partial<PaymentFacts> = {}): PaymentFacts => ({ status, amount: 50_000, expiresAt, acceptUntil, ...over });

describe("state machine", () => {
  it("allows the documented moves and refuses going backwards", () => {
    expect(canMovePayment("pending", "paid")).toBe(true);
    expect(canMovePayment("paid", "refunded")).toBe(true);
    expect(canMovePayment("paid", "pending")).toBe(false);
    expect(canMovePayment("cancelled", "paid")).toBe(false);
    expect(canMovePayment("refunded", "paid")).toBe(false);
    expect(canMoveAttempt("succeeded", "pending")).toBe(false);
    // Every move confirmPaid can ask for is in the table.
    expect(canMovePayment("failed", "paid")).toBe(true);
    expect(canMoveAttempt("failed", "succeeded")).toBe(true);
    expect(canMoveAttempt("created", "succeeded")).toBe(true);
    expect(() => assertPaymentMove("paid", "pending")).toThrow(/Illegal/);
  });
});

describe("decideConfirmation", () => {
  it("accepts a payment in time", () => {
    expect(decideConfirmation(facts("pending"), { paidAmount: 50_000, paidAt: null, now: t("12:10:00") })).toEqual({ kind: "accept", withinGrace: false, overpaid: 0 });
  });

  it("accepts a payment in the grace period and says so", () => {
    expect(decideConfirmation(facts("pending"), { paidAmount: 50_000, paidAt: null, now: t("12:17:59") })).toEqual({ kind: "accept", withinGrace: true, overpaid: 0 });
  });

  it("auto-cancels a payment confirmed after accept_until, even a gateway's own earlier time is not enough while pending", () => {
    expect(decideConfirmation(facts("pending"), { paidAmount: 50_000, paidAt: null, now: t("12:18:01") })).toEqual({ kind: "auto_cancel", reason: "late_payment", refundAmount: 50_000 });
  });

  it("accepts an expired payment only when the gateway's trusted time is before expires_at", () => {
    expect(decideConfirmation(facts("expired"), { paidAmount: 50_000, paidAt: t("12:14:59"), now: t("12:40:00") }).kind).toBe("accept");
    expect(decideConfirmation(facts("expired"), { paidAmount: 50_000, paidAt: t("12:15:01"), now: t("12:40:00") }).kind).toBe("auto_cancel");
    expect(decideConfirmation(facts("expired"), { paidAmount: 50_000, paidAt: null, now: t("12:40:00") }).kind).toBe("auto_cancel");
  });

  it("never accepts a payment after a cancel", () => {
    expect(decideConfirmation(facts("cancelled"), { paidAmount: 50_000, paidAt: t("12:01:00"), now: t("12:02:00") })).toMatchObject({ kind: "auto_cancel", reason: "late_payment" });
  });

  it("refunds a second payment of a paid payment", () => {
    for (const s of ["paid", "partially_refunded", "refunded"] as const) {
      expect(decideConfirmation(facts(s), { paidAmount: 50_000, paidAt: null, now: t("12:05:00") })).toEqual({ kind: "auto_cancel", reason: "duplicate_payment", refundAmount: 50_000 });
    }
  });

  it("refunds an underpayment in full and accepts an overpayment", () => {
    expect(decideConfirmation(facts("pending"), { paidAmount: 49_999, paidAt: null, now: t("12:05:00") })).toEqual({ kind: "auto_cancel", reason: "underpaid", refundAmount: 49_999 });
    expect(decideConfirmation(facts("pending"), { paidAmount: 52_000, paidAt: null, now: t("12:05:00") })).toEqual({ kind: "accept", withinGrace: false, overpaid: 2_000 });
  });

  it("a late underpayment is late first", () => {
    expect(decideConfirmation(facts("pending"), { paidAmount: 100, paidAt: null, now: t("13:00:00") })).toMatchObject({ reason: "late_payment" });
  });
});

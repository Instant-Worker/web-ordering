import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { pushBlocker } = await import("@/server/pos/jobs");

/*
 * Orders reach ESB only once fully paid (owner, 20 Okt 2026, CLAUDE.md): an online payment at its
 * finality policy, or Counter's full payment for an order paid at the counter or on a table bill. An
 * order with nothing to pay is paid in full. Checked when a push is queued and again before it is sent.
 */
describe("the POS push waits for full payment", () => {
  const order = (payment_status: string, grand_total = "40000") => ({ status: "placed", payment_status, grand_total, is_test: false, kitchen_awaits_payment: false });

  it("holds an order still owed at the counter or on a table bill", () => {
    expect(pushBlocker(order("pay_at_counter"))).toBe("order payment pay_at_counter before push");
    expect(pushBlocker(order("on_bill"))).toBe("order payment on_bill before push");
    expect(pushBlocker(order("pending"))).toBe("order payment pending before push");
    expect(pushBlocker(order("unpaid"))).toBe("order payment unpaid before push");
  });

  it("sends a paid order, one an aggregator paid, and one partly refunded", () => {
    for (const status of ["paid", "paid_by_partner", "partially_refunded"]) expect(pushBlocker(order(status))).toBeNull();
  });

  it("sends an order with nothing to pay, at the counter or on a table bill (review 5589574096 of #536)", () => {
    expect(pushBlocker(order("pay_at_counter", "0"))).toBeNull();
    // No payment can settle a bill that owes nothing, so its Rp0 order goes as it is sent.
    expect(pushBlocker(order("on_bill", "0"))).toBeNull();
    expect(pushBlocker(order("pending", "0"))).toBe("order payment pending before push");
  });
});

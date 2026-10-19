import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { nextOrderStatus } from "@/server/counter/kitchen";

const order = (over: Partial<Parameters<typeof nextOrderStatus>[0]> = {}) => ({
  status: "ready",
  payment_status: "pay_at_counter",
  grand_total: "25000",
  table_session_id: null,
  ...over,
});

describe("the order's status follows its kitchen items", () => {
  it("completes a served order once it is paid", () => {
    expect(nextOrderStatus(order({ payment_status: "paid" }), ["served", "served"])).toBe("completed");
  });

  it("holds a served order that still owes money at ready", () => {
    expect(nextOrderStatus(order(), ["served", "served"])).toBe("ready");
  });

  it("completes a Rp0 order when everything is served, with no payment to wait for (#439)", () => {
    expect(nextOrderStatus(order({ grand_total: "0" }), ["served"])).toBe("completed");
    expect(nextOrderStatus(order({ grand_total: 0 }), ["served", "served"])).toBe("completed");
  });

  it("leaves a Rp0 order on an open bill to the bill", () => {
    expect(nextOrderStatus(order({ grand_total: "0", payment_status: "on_bill", table_session_id: "s-1" }), ["served"])).toBe("ready");
  });

  it("does not complete a Rp0 order before every item is served", () => {
    expect(nextOrderStatus(order({ grand_total: "0" }), ["served", "ready"])).toBe("ready");
    expect(nextOrderStatus(order({ status: "placed", grand_total: "0" }), ["preparing", "queued"])).toBe("preparing");
  });

  it("never moves an order back from ready, and leaves orders that no longer follow the kitchen alone", () => {
    expect(nextOrderStatus(order(), ["ready", "preparing"])).toBe("ready");
    expect(nextOrderStatus(order({ status: "cancelled", grand_total: "0" }), ["served"])).toBe("cancelled");
    expect(nextOrderStatus(order({ status: "placed" }), [])).toBe("placed");
  });
});

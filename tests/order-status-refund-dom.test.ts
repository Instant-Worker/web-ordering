// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import type { PlacedOrder } from "@/types/ordering";

/*
 * The guest's status page for an order whose late payment was taken but could not revive it (#366,
 * review of #383): it says the money comes back and never offers to pay again. The view function is
 * tested on its own in guest-status-view.test.ts; this renders the page itself, so a branch removed
 * from OrderStatusExperience fails here.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const copy = getOrderingCopy("id");
const page = vi.hoisted(() => ({ order: null as PlacedOrder | null, checks: 0 }));

vi.mock("@/components/ordering/OrderProvider", () => ({
  useOrder: () => ({
    tenant: { slug: "kedai-uji", onlinePayment: null },
    placedOrder: page.order,
    cart: { lines: [] },
    copy,
    locale: "id",
    clearCart: () => {},
    restartCheckout: () => {},
  }),
}));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => {} }) }));
// The placed-order screens are not under test; a marker shows when the page fell through to them.
vi.mock("@/components/ordering/OrderSuccessExperience", () => ({
  CancelledOrder: () => createElement("p", { "data-testid": "cancelled" }),
  OrderBill: () => null,
  PlacedOrderStatus: () => createElement("p", { "data-testid": "placed" }),
}));
vi.mock("@/lib/ordering/guest-order", () => ({
  checkPayment: async () => {
    page.checks += 1;
    return { ok: true, value: page.order };
  },
  fetchOrder: async () => page.order,
}));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => "opened" }));

const { OrderStatusExperience } = await import("@/components/ordering/OrderStatusExperience");

function order(overrides: Partial<PlacedOrder>): PlacedOrder {
  return {
    id: "order-1",
    orderNo: "A-017",
    queueNumber: null,
    channel: "takeaway",
    tableCode: null,
    status: "expired",
    paymentStatus: "unpaid",
    subtotal: 20_000,
    discountTotal: 0,
    discounts: [],
    chargeTotal: 0,
    roundingAmount: 0,
    grandTotal: 20_000,
    charges: [],
    items: [],
    placedAt: "2026-10-19T05:00:00.000Z",
    pickup: null,
    payment: { status: "paid" } as PlacedOrder["payment"],
    cancellation: null,
    ...overrides,
  };
}

describe("status page for a late payment waiting for a refund (#366)", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    page.checks = 0;
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const render = (value: PlacedOrder) => {
    page.order = value;
    act(() => root!.render(createElement(OrderStatusExperience, { orderId: value.id })));
  };
  // The message paragraph, read whole: an exact match, so a body cut short or joined to another fails (nit on #437).
  const body = () => host.querySelector("main > p:last-of-type")?.textContent;
  const payAgain = () => [...host.querySelectorAll("button")].filter((b) => b.textContent?.includes(copy.payAgain));

  it("shows the refund message for an expired order and no way to pay again", () => {
    render(order({ status: "expired" }));
    expect(host.querySelector("h1")!.textContent).toBe(copy.paidAfterExpiryTitle);
    expect(body()).toBe(copy.paidAfterExpiryBody);
    expect(host.textContent).toContain("A-017");
    expect(payAgain()).toEqual([]);
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("[data-testid=placed]")).toBeNull();
    expect(page.checks).toBe(0);
  });

  it("shows the neutral refund message for an order its own payment ended, without saying the shop cancelled it", () => {
    render(order({ status: "cancelled", cancellation: { by: "payment", reason: null }, refundPending: 20_000 }));
    expect(host.querySelector("h1")!.textContent).toBe(copy.paidAfterPaymentEndTitle);
    expect(body()).toBe(copy.paidAfterPaymentEndBody);
    expect(host.textContent).not.toContain("toko membatalkan");
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("[data-testid=placed]")).toBeNull();
  });

  it("says the refund is already on its way when the gateway took it back automatically (#489)", () => {
    render(order({ status: "cancelled", cancellation: { by: "payment", reason: null }, refundPending: 0 }));
    expect(host.querySelector("h1")!.textContent).toBe(copy.paidAfterPaymentEndTitle);
    expect(body()).toBe(copy.paidAfterPaymentEndRefunded);
    expect(body()).not.toContain("kasir");
    expect(host.querySelector("button")).toBeNull();
  });

  it("never says the order cannot be made now for an order its own payment ended: it is never revived (#489)", () => {
    expect(copy.paidAfterPaymentEndBody).not.toContain("tidak bisa dibuat lagi");
    expect(getOrderingCopy("en").paidAfterPaymentEndBody).not.toContain("can't be made");
  });

  it("still offers to order again when the payment ended without money", () => {
    render(order({ status: "expired", payment: { status: "expired" } as PlacedOrder["payment"] }));
    expect(host.querySelector("h1")!.textContent).toBe(copy.paymentEndedTitle.expired);
    expect(payAgain()).toHaveLength(1);
  });

  it("shows the method, the warning and the way on, as the design board does", () => {
    render(order({ status: "cancelled", paymentStatus: "unpaid", payment: { status: "failed", method: "va_bca" } as PlacedOrder["payment"] }));
    expect(host.querySelector("h1")!.textContent).toBe("Pembayaran belum berhasil");
    expect(host.querySelector(".pay-result__card")!.textContent).toContain("Virtual account BCA");
    expect(host.querySelector(".pay-result__notice")!.textContent).toContain("hubungi kasir");
    expect([...host.querySelectorAll(".pay-result__actions button")].map((b) => b.textContent)).toContain("Coba lagi");
  });
});

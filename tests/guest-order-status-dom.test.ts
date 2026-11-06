// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { PlacedOrder } from "@/types/ordering";

/*
 * The guest's order status page (#387): a refunded order says "Dikembalikan", not the status code; the
 * guest's note shows under its dish; an order paid at the counter after it went to the kitchen says only
 * that the payment arrived.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => "classic" as const, useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/components/ordering/WinCampaignCard", () => ({ WinCampaignCard: () => null }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/guest-order", async (actual) => ({ ...(await actual<object>()), fetchOrder: async () => null }));

const { PlacedOrderStatus } = await import("@/components/ordering/OrderSuccessExperience");

const placed = (over: Partial<PlacedOrder>): PlacedOrder => ({
  id: "o1",
  orderNo: "A012",
  queueNumber: "12",
  channel: "takeaway",
  tableCode: null,
  status: "placed",
  paymentStatus: "pay_at_counter",
  subtotal: 50_000,
  discountTotal: 0,
  discounts: [],
  chargeTotal: 0,
  roundingAmount: 0,
  grandTotal: 50_000,
  charges: [],
  items: [{ name: "Kopi Susu Gula Aren", qty: 2, lineTotal: 50_000, options: ["Less sugar"], note: "Es dipisah" }],
  placedAt: "2026-10-19T05:00:00.000Z",
  pickup: null,
  payment: null,
  refundPending: 0,
  ...over,
});

describe("the guest's order status page", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    order.value = { tenant: getTenantBySlug("nostro-cafe")!, copy: getOrderingCopy("id"), locale: "id", clearPlacedOrder: () => undefined };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const show = (initial: PlacedOrder) => act(() => root!.render(createElement(PlacedOrderStatus, { initial })));

  it("says \"Dikembalikan\" for a refunded order and payment, never the status code", () => {
    show(placed({ status: "refunded", paymentStatus: "refunded" }));
    expect(host.querySelector(".success-card__status")!.textContent).toBe("Dikembalikan");
    expect(host.textContent).not.toContain("refunded");
  });

  it("shows the guest's note under its dish", () => {
    show(placed({}));
    const item = host.querySelector(".success-card__items li")!;
    expect(item.textContent).toContain("Less sugar");
    expect(item.textContent).toContain("Catatan: Es dipisah");
  });

  it("shows the order number, not the queue number", () => {
    show(placed({}));
    expect(host.querySelector(".success-screen__number")!.textContent).toBe("A012");
    expect(host.textContent).not.toContain("#12");
  });

  it("says only that the payment arrived when an order paid at the counter is paid", () => {
    show(placed({ paymentStatus: "paid", payment: null }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe("Pembayaran sudah kami terima.");
  });

  it("still says the order goes to the kitchen when it was paid online first", () => {
    show(placed({ paymentStatus: "paid", payment: { paymentId: "p1", status: "paid" } as PlacedOrder["payment"] }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe("Pembayaran sudah kami terima. Pesananmu diteruskan ke dapur.");
  });

  it.each([
    ["refunded", "refunded", "Dikembalikan"],
    ["completed", "partially_refunded", "Sebagian dikembalikan"],
  ] as const)("keeps \"Total\" on the total row of a %s order with payment %s", (status, paymentStatus, word) => {
    show(placed({ status, paymentStatus }));
    expect(host.textContent).toContain("TotalRp50.000");
    expect(host.textContent).not.toContain(`${word}Rp50.000`);
  });

  it.each([
    ["refunded", "refunded", "Pembayaran sudah kami kembalikan."],
    ["completed", "partially_refunded", "Sebagian pembayaran sudah kami kembalikan."],
  ] as const)("tells a %s guest with payment %s the money came back, never to pay at the cashier", (status, paymentStatus, lead) => {
    show(placed({ status, paymentStatus }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe(lead);
    expect(host.textContent).not.toContain("bayar di kasir");
  });

  it.each([
    ["refunded", "refunded"],
    ["completed", "partially_refunded"],
  ] as const)("says the refund is being processed, not returned, while a %s order's refund with payment %s is pending", (status, paymentStatus) => {
    show(placed({ status, paymentStatus, refundPending: 20_000 }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe("Pengembalian dana sedang kami proses. Tanyakan ke kasir dengan nomor pesanan ini.");
    expect(host.textContent).not.toContain("sudah kami kembalikan");
  });

  it("never asks the guest to pay at the counter for a Rp0 order, before or after it is done (#524)", () => {
    const free = { paymentStatus: "pay_at_counter" as const, subtotal: 0, grandTotal: 0, nothingDue: true, items: [{ name: "Harga Nol", qty: 1, lineTotal: 0, options: [], note: null }] };
    for (const status of ["placed", "preparing", "completed"] as const) {
      show(placed({ ...free, status }));
      expect(host.querySelector(".success-screen__lead")!.textContent).toBe("Tidak ada yang perlu dibayar.");
      expect(host.textContent!.toLowerCase()).not.toContain("bayar di kasir");
      const total = [...host.querySelectorAll(".success-card > div")].at(-1)!;
      expect(total.textContent).toBe("TotalRp0");
    }
    order.value = { ...order.value, copy: getOrderingCopy("en"), locale: "en" };
    show(placed({ ...free, status: "completed" }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe("Nothing to pay.");
    expect(host.textContent!.toLowerCase()).not.toContain("pay at the cashier");
  });

  it.each([
    ["on_bill", "placed"],
    ["paid", "completed"],
  ] as const)("says there is nothing to pay for an Rp0 order %s, never \"Lunas Rp0\" (#556 N-2)", (paymentStatus, status) => {
    // An Rp0 order on a table bill, and the same order once closing the bill settled it with no payment.
    const free = { tableCode: "7", channel: "dine_in", subtotal: 0, grandTotal: 0, nothingDue: true, items: [{ name: "Harga Nol", qty: 1, lineTotal: 0, options: [], note: null }] };
    show(placed({ ...free, paymentStatus, status }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe("Tidak ada yang perlu dibayar.");
    expect(host.textContent).not.toContain("Pembayaran sudah kami terima");
    const total = [...host.querySelectorAll(".success-card > div")].at(-1)!;
    expect(total.textContent).toBe("TotalRp0");
  });

  it("still asks for payment at the counter when something is due", () => {
    show(placed({}));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe("Tunjukkan nomor ini dan bayar di kasir.");
    expect(host.textContent).toContain("Bayar di kasir");
  });

  it("labels the total row from the bill words, which have no refund word (#387)", () => {
    const copy = getOrderingCopy("id");
    expect(copy.billLabel.paid).toBe("Lunas");
    expect(Object.keys(copy.billLabel)).not.toContain("refunded");
    expect(Object.keys(copy.billLabel)).not.toContain("partially_refunded");
    expect("paymentStatus" in copy).toBe(false);
  });
});

describe("the guest's order status page names how often an option was taken (#526)", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    order.value = { tenant: getTenantBySlug("nostro-cafe")!, copy: getOrderingCopy("id"), locale: "id", clearPlacedOrder: () => undefined };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const show = (initial: PlacedOrder) => act(() => root!.render(createElement(PlacedOrderStatus, { initial })));

  it("writes 3× Telur and leaves a single Kerupuk as it was", () => {
    show(placed({ items: [{ name: "Nasi Goreng", qty: 1, lineTotal: 55_000, options: ["Telur", "Kerupuk"], optionParents: [null, null], optionQtys: [3, 1], note: null }] }));
    expect(host.querySelector(".success-card__items li")!.textContent).toContain("3× Telur, Kerupuk");
  });

  it("reads an order saved before this change as the names it has, no invented count", () => {
    show(placed({ items: [{ name: "Nasi Goreng", qty: 1, lineTotal: 30_000, options: ["Telur"], note: null }] }));
    expect(host.querySelector(".success-card__items li")!.textContent).toContain("Telur");
    expect(host.querySelector(".success-card__items li")!.textContent).not.toContain("1× Telur");
  });
});

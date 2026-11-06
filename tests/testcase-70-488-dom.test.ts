// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { PlacedOrder } from "@/types/ordering";

/*
 * Kasus uji Issue #488 (#70), sisi halaman: seorang tamu di tagihan meja yang QRIS-nya dibayar setelah
 * tagihannya ditutup menunggu uangnya kembali (ADR-034). Halaman pesanannya harus menulis
 * "Pengembalian dana sedang kami proses", bukan mengajaknya bayar di kasir, selama refund itu
 * `pending` — dan kembali ke kalimat tagihan begitu staf mengembalikan uangnya.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/components/ordering/WinCampaignCard", () => ({ WinCampaignCard: () => null }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/guest-order", async (actual) => ({ ...(await actual<object>()), fetchOrder: async () => null }));

const { PlacedOrderStatus } = await import("@/components/ordering/OrderSuccessExperience");
const copy = getOrderingCopy("id");

const round = (over: Partial<PlacedOrder>): PlacedOrder => ({
  id: "r1",
  orderNo: "T-004",
  queueNumber: null,
  channel: "dine_in",
  tableCode: "1",
  status: "placed",
  paymentStatus: "on_bill",
  subtotal: 50_000,
  discountTotal: 0,
  discounts: [],
  chargeTotal: 0,
  roundingAmount: 0,
  grandTotal: 50_000,
  charges: [],
  items: [{ name: "Kopi Susu Gula Aren", qty: 1, lineTotal: 50_000, options: [], note: null }],
  placedAt: "2026-09-26T05:00:00.000Z",
  pickup: null,
  payment: null,
  refundPending: 0,
  ...over,
});

describe("halaman pesanan tamu saat refund tagihan meja menunggu (#488)", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    order.value = { tenant: getTenantBySlug("nostro-cafe")!, copy, locale: "id", clearPlacedOrder: () => undefined };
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

  it("says the refund is being processed instead of asking a table guest to pay at the cashier", () => {
    show(round({ refundPending: 40_000 }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe(copy.orderRefundPending);
    expect(host.textContent).not.toContain("Bayar di kasir saat selesai");
  });

  it("says it too once the bill is closed and its rounds read paid", () => {
    show(round({ paymentStatus: "paid", refundPending: 40_000 }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe(copy.orderRefundPending);
  });

  it("keeps the bill sentence once the money is back, so nothing else on the page changes", () => {
    show(round({ refundPending: 0 }));
    expect(host.querySelector(".success-screen__lead")!.textContent).toBe(copy.orderReceivedBill("1"));
  });
});

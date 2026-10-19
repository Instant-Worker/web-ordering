// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { PlacedOrder } from "@/types/ordering";

/*
 * A card or QRIS refund stays pending until staff return it (ADR-034), often after the order is
 * completed or refunded (#480, review of #396). The status page keeps refreshing while anything is
 * pending, so "Pengembalian dana sedang kami proses" turns into "returned" without a reload. It stops
 * once the order is final and nothing is pending.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ value: {} as Record<string, unknown>, next: null as PlacedOrder | null, fetches: 0 }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => state.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/components/ordering/WinCampaignCard", () => ({ WinCampaignCard: () => null }));
vi.mock("@/components/ordering/OrderFeedback", () => ({ OrderFeedback: () => null }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/guest-order", async (actual) => ({
  ...(await actual<object>()),
  fetchOrder: async () => {
    state.fetches += 1;
    return state.next;
  },
}));

const { PlacedOrderStatus } = await import("@/components/ordering/OrderSuccessExperience");
const copy = getOrderingCopy("id");

const placed = (over: Partial<PlacedOrder>): PlacedOrder => ({
  id: "o1",
  orderNo: "A012",
  queueNumber: "12",
  channel: "takeaway",
  tableCode: null,
  status: "completed",
  paymentStatus: "partially_refunded",
  subtotal: 50_000,
  discountTotal: 0,
  discounts: [],
  chargeTotal: 0,
  roundingAmount: 0,
  grandTotal: 50_000,
  charges: [],
  items: [{ name: "Kopi Susu Gula Aren", qty: 2, lineTotal: 50_000, options: [], note: null }],
  placedAt: "2026-10-19T05:00:00.000Z",
  pickup: null,
  payment: null,
  refundPending: 25_000,
  ...over,
});

describe("status page polling while a refund is pending (#480)", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    state.value = { tenant: getTenantBySlug("nostro-cafe")!, copy, locale: "id", clearPlacedOrder: () => undefined };
    state.next = null;
    state.fetches = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host.remove();
    vi.useRealTimers();
  });

  const tick = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
  };

  it.each([
    ["completed", "partially_refunded"],
    ["refunded", "refunded"],
  ] as const)("keeps refreshing a %s order until its pending refund is returned", async (status, paymentStatus) => {
    act(() => root!.render(createElement(PlacedOrderStatus, { initial: placed({ status, paymentStatus }) })));
    expect(host.textContent).toContain(copy.orderRefundPending);

    state.next = placed({ status, paymentStatus, refundPending: 0 });
    await tick();
    expect(state.fetches).toBe(1);
    expect(host.textContent).not.toContain(copy.orderRefundPending);

    // Final and nothing pending: no more requests.
    await tick();
    await tick();
    expect(state.fetches).toBe(1);
  });

  it("does not poll a completed order with nothing pending", async () => {
    act(() => root!.render(createElement(PlacedOrderStatus, { initial: placed({ paymentStatus: "paid", refundPending: 0 }) })));
    await tick();
    await tick();
    expect(state.fetches).toBe(0);
  });
});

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

const state = vi.hoisted(() => ({ value: {} as Record<string, unknown>, next: null as PlacedOrder | null, fetches: 0, gate: null as Promise<void> | null }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => "classic" as const, useOrder: () => state.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/components/ordering/WinCampaignCard", () => ({ WinCampaignCard: () => null }));
vi.mock("@/components/ordering/OrderFeedback", () => ({ OrderFeedback: () => null }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/guest-order", async (actual) => ({
  ...(await actual<object>()),
  fetchOrder: async () => {
    state.fetches += 1;
    if (state.gate) await state.gate;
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
    state.gate = null;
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

  it("slows down after five minutes, stops after thirty and offers \"Muat ulang\" (#483 review)", async () => {
    // Staff have not returned the refund yet: every answer is still pending.
    state.next = placed({});
    act(() => root!.render(createElement(PlacedOrderStatus, { initial: placed({}) })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(state.fetches).toBe(30);
    // Then once a minute.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(state.fetches).toBe(31);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25 * 60_000);
    });
    const atStop = state.fetches;
    expect(atStop).toBeLessThanOrEqual(56);
    const reload = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === copy.refundCheckReload);
    expect(reload).toBeDefined();
    expect(host.textContent).toContain(copy.refundCheckPaused);
    // Nothing more on its own.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(state.fetches).toBe(atStop);
    // "Muat ulang" asks now, and the page keeps checking again.
    state.next = placed({ refundPending: 0 });
    await act(async () => {
      reload!.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(state.fetches).toBe(atStop + 1);
    expect(host.textContent).not.toContain(copy.orderRefundPending);
    expect(host.textContent).not.toContain(copy.refundCheckPaused);
  });

  it("schedules nothing more once the page is gone, even when a check was still on its way (#500 review)", async () => {
    let open: () => void = () => undefined;
    state.gate = new Promise<void>((resolve) => (open = resolve));
    state.next = placed({});
    act(() => root!.render(createElement(PlacedOrderStatus, { initial: placed({}) })));
    await tick();
    expect(state.fetches).toBe(1);
    act(() => root!.unmount());
    root = null;
    await act(async () => {
      open();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(state.fetches).toBe(1);
  });

  it("does not poll a completed order with nothing pending", async () => {
    act(() => root!.render(createElement(PlacedOrderStatus, { initial: placed({ paymentStatus: "paid", refundPending: 0 }) })));
    await tick();
    await tick();
    expect(state.fetches).toBe(0);
  });
});

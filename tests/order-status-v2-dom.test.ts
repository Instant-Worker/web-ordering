// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { PlacedOrder } from "@/types/ordering";

/* The success screen of Servana Order v2 (ORD2-12 part d): a live-update note while the kitchen works, none once final. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/components/ordering/WinCampaignCard", () => ({ WinCampaignCard: () => null }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));

const fetched = vi.hoisted(() => ({ next: null as unknown }));
vi.mock("@/lib/ordering/guest-order", async (actual) => ({ ...(await actual<object>()), fetchOrder: async () => fetched.next }));

const { PlacedOrderStatus } = await import("@/components/ordering/OrderSuccessExperience");
const copy = getOrderingCopy("id");

const placed = (over: Partial<PlacedOrder>): PlacedOrder => ({
  id: "o1",
  orderNo: "A012",
  queueNumber: "12",
  channel: "takeaway",
  tableCode: null,
  status: "preparing",
  paymentStatus: "paid",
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
  refundPending: 0,
  ...over,
});

describe("the v2 success screen", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  const show = (initial: PlacedOrder, tenant: object = {}) => {
    order.value = { tenant: { ...getTenantBySlug("nostro-cafe")!, ...tenant }, copy, locale: "id", clearPlacedOrder: () => undefined };
    return act(() => root!.render(createElement(PlacedOrderStatus, { initial })));
  };
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("tells the guest the page updates by itself while the order is in the kitchen", async () => {
    await show(placed({}));
    expect(host.querySelector(".success-screen__live")!.textContent).toBe(copy.checkoutV2.statusLive);
  });

  it("says nothing of live updates once the order is final", async () => {
    await show(placed({ status: "completed" }));
    expect(host.querySelector(".success-screen__live")).toBeNull();
  });

  it("marks the one current step on the kitchen's path and the earlier ones done", async () => {
    await show(placed({ status: "ready" }));
    const steps = [...host.querySelectorAll(".status-steps li")];
    expect(steps.map((li) => li.textContent)).toEqual(["Diterima", "Sedang disiapkan", "Siap", "Selesai"]);
    expect(steps.map((li) => li.getAttribute("data-state"))).toEqual(["done", "done", "current", "next"]);
    expect(host.querySelectorAll("[aria-current=step]")).toHaveLength(1);
  });

  it("draws an old sent_to_pos order as placed, and no path for a refunded one", async () => {
    await show(placed({ status: "sent_to_pos" }));
    expect(host.querySelector("[aria-current=step]")!.textContent).toBe("Diterima");
  });

  it("draws no path for a refunded order", async () => {
    await show(placed({ status: "refunded" }));
    expect(host.querySelector(".status-steps")).toBeNull();
  });

  it("folds picks after three lines behind 'Lihat semua'", async () => {
    const options = ["A", "B", "C", "D", "E", "F", "G"];
    await show(placed({ items: [{ name: "Kopi", qty: 1, lineTotal: 1000, options, optionParents: [null, 0, null, 2, null, 4, null], note: null }] }));
    const list = host.querySelector(".picked-options")!;
    expect(list.querySelectorAll(":scope > li")).toHaveLength(4); // 3 lines and the button
    const toggle = host.querySelector<HTMLButtonElement>(".picked-options__toggle")!;
    expect(toggle.textContent).toBe(copy.checkoutV2.pickedShowAll);
    await act(() => toggle.click());
    expect(host.querySelectorAll(".picked-options > li")).toHaveLength(5);
    expect(host.querySelector(".picked-options__toggle")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("does not fold picks that have no levels: they read as one line", async () => {
    await show(placed({ items: [{ name: "Kopi", qty: 1, lineTotal: 1000, options: ["A", "B", "C", "D", "E"], note: null }] }));
    expect(host.querySelector(".picked-options__toggle")).toBeNull();
    expect(host.querySelector(".success-card__items small")!.textContent).toBe("A, B, C, D, E");
  });

  it("says how an order without a buzzer number is called, while the store asks for numbers", async () => {
    await show(placed({ buzzerNumber: null }), { buzzer: { max: 99 } });
    expect(host.querySelector(".buzzer-line strong")!.textContent).toBe(copy.buzzerByCode);
  });

  it("does not say it once the payment time ran out", async () => {
    await show(placed({ status: "expired", paymentStatus: "unpaid", buzzerNumber: null }), { buzzer: { max: 99 } });
    expect(host.querySelector(".buzzer-line")).toBeNull();
  });

  it("says nothing of a buzzer when the store does not ask for numbers", async () => {
    await show(placed({ buzzerNumber: null }), { buzzer: null });
    expect(host.querySelector(".buzzer-line")).toBeNull();
  });

  it("says it is reconnecting when a status check fails, and keeps the last status", async () => {
    vi.useFakeTimers();
    try {
      fetched.next = null;
      await show(placed({}));
      await act(async () => { await vi.advanceTimersByTimeAsync(10_500); });
      expect(host.querySelector(".success-screen__live")!.textContent).toBe(copy.checkoutV2.statusReconnecting);
      expect(host.querySelector(".success-card__status")!.textContent).toBe("Sedang disiapkan");
      fetched.next = placed({ status: "ready" });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_500); });
      expect(host.querySelector(".success-screen__live")!.textContent).toBe(copy.checkoutV2.statusLive);
      expect(host.querySelector(".success-card__status")!.textContent).toBe("Siap");
    } finally {
      vi.useRealTimers();
    }
  });
});

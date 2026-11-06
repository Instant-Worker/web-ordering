// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { PlacedOrder } from "@/types/ordering";

/* The success screen of Servana Order v2 (ORD2-12 part d): a live-update note while the kitchen works, none once final, none on classic. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => "classic" as const, useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/components/ordering/WinCampaignCard", () => ({ WinCampaignCard: () => null }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/guest-order", async (actual) => ({ ...(await actual<object>()), fetchOrder: async () => null }));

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
  const show = (uiVersion: "classic" | "v2", initial: PlacedOrder) => {
    order.value = { tenant: getTenantBySlug("nostro-cafe")!, copy, locale: "id", uiVersion, clearPlacedOrder: () => undefined };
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
    await show("v2", placed({}));
    expect(host.querySelector(".success-screen__live")!.textContent).toBe(copy.checkoutV2.statusLive);
  });

  it("says nothing of live updates once the order is final", async () => {
    await show("v2", placed({ status: "completed" }));
    expect(host.querySelector(".success-screen__live")).toBeNull();
  });

  it("leaves classic as it was", async () => {
    await show("classic", placed({}));
    expect(host.querySelector(".success-screen__live")).toBeNull();
  });
});

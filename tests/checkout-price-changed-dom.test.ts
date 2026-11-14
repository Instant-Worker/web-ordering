// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { CartLine, OrderQuote } from "@/types/ordering";

/*
 * Checkout after the server refused the total (#389 review): the refusal carries a fresh quote, and the
 * line list must take its line prices too. Before, only the total moved and the line kept the old price,
 * the very mismatch QA filed as T-ORD-3-11.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => "closed" }));

const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { CheckoutExperience } = await import("@/components/ordering/CheckoutExperience");
const copy = getOrderingCopy("id");
const base = getTenantBySlug("nostro-cafe")!;
const tenant = { ...base, serviceModes: ["TAKEAWAY"], guestPayment: { TAKEAWAY: "counter" }, onlinePayment: undefined };

const line: CartLine = {
  id: "line-1",
  tenantId: base.id,
  menuSnapshotId: "menu",
  menuItemId: "nasi-goreng",
  menuItemName: "Nasi Goreng Kampung",
  basePriceRupiah: 22_000,
  quantity: 1,
  selectedModifierOptions: [],
  note: "",
};
const quoteAt = (price: number): OrderQuote => ({
  subtotal: price,
  discounts: [],
  discountTotal: 0,
  memberPromotions: [],
  discount: null,
  voucherError: null,
  charges: [],
  roundingAmount: 0,
  grandTotal: price,
  payment: "counter",
  minOrderAmount: 0,
  preorder: null,
  lineTotals: [price],
});

let root: Root | null = null;
let host: HTMLElement;
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));

beforeEach(() => {
  // The page's quote, from before the owner raised the price.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ quote: quoteAt(22_000) }), { status: 200 })));
  order.value = {
    tenant,
    cart: { tenantId: base.id, serviceMode: "TAKEAWAY", lines: [line] },
    copy,
    menu: nostroFixtureMenu,
    locale: "id",
    entry: { storeId: "4e0d0000-0000-4000-8000-000000000101", storeCode: "TBT", table: null },
    orderingBlock: null,
    loyalty: null,
    voucherCode: null,
    setVoucherCode: () => undefined,
    setLoyaltyOpen: () => undefined,
    showToast: () => undefined,
    // The server priced the order again at Rp25.000 and refused the total the guest saw.
    placeOrder: vi.fn(async () => ({
      ok: false,
      error: { code: "price_changed", message: "", details: { expectedGrandTotal: 22_000, ...quoteAt(25_000) } },
    })),
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

describe("checkout after a refused total", () => {
  it("shows the fresh quote's line price and says a price moved", async () => {
    await act(async () => root!.render(createElement(CheckoutExperience)));
    await settle();
    await settle();
    const items = () => host.querySelector(".checkout-items-card")!.textContent!;
    expect(items()).toContain("Rp22.000");
    const send = host.querySelector<HTMLButtonElement>(".payment-dock button")!;
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    // The price counts up to its new value (AnimatedRupiah), so give it its time.
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 700))));
    expect(items()).toContain("Rp25.000");
    expect(items()).not.toContain("Rp22.000");
    // The moved line is marked, and the refused total's notice is the only one: no second "a price moved" (#450 review).
    expect(host.querySelectorAll('.cart-line[data-changed="true"]')).toHaveLength(1);
    expect(host.querySelectorAll(".checkout-alert--notice")).toHaveLength(1);
    // And it is the refused total's own words, not the line list's (#493 review).
    expect(host.textContent).toContain(copy.priceChanged);
    expect(host.textContent).not.toContain(copy.linePricesUpdated);
  });
});

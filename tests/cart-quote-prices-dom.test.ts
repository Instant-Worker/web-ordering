// @vitest-environment happy-dom
import { act, createElement, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { CartLine, OrderQuote } from "@/types/ordering";

/*
 * #520: back from checkout after a price change, the cart kept the old line prices and subtotal although
 * its own server quote had the new ones. The cart now shows the server's prices whenever they differ from
 * what it holds, and says so; when they match, nothing changes on screen.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const requestQuote = vi.hoisted(() => vi.fn());
vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => "classic" as const, useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));
// The rupiah count-up only decorates; the figure it lands on is what this is about.
vi.mock("@/components/ordering/motion", async (importActual) => {
  const { formatIdr } = await import("@/lib/ordering/cart");
  return { ...(await importActual<typeof import("@/components/ordering/motion")>()), AnimatedRupiah: ({ value }: { value: number }) => formatIdr(value) };
});
vi.mock("@/lib/ordering/guest-order", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ordering/guest-order")>()),
  requestQuote,
}));

const { CartExperience } = await import("@/components/ordering/CartExperience");

const copy = getOrderingCopy("id");
const tenant = getTenantBySlug("nostro-cafe")!;
const menu = nostroFixtureMenu;
const dish = menu.menuItems.find((item) => item.available && item.modifierGroups.length === 0)!;
const line: CartLine = {
  id: "line-1", tenantId: tenant.id, menuSnapshotId: menu.id, menuItemId: dish.id, menuItemName: dish.name,
  basePriceRupiah: 12500, quantity: 2, selectedModifierOptions: [], note: "",
};

const quote = (lineTotal: number): OrderQuote => ({
  subtotal: lineTotal, discounts: [], discountTotal: 0, memberPromotions: [], charges: [], roundingAmount: 0, grandTotal: lineTotal,
  payment: "counter", minOrderAmount: 0, preorder: null, lineTotals: [lineTotal],
});

function context(lines: CartLine[] = [line]) {
  return {
    tenant: { ...tenant, guestPayment: { DINE_IN: "counter", TAKEAWAY: "counter" } },
    menu,
    cart: { tenantId: tenant.id, serviceMode: "TAKEAWAY", lines },
    copy,
    locale: "id",
    setLocale: () => undefined,
    entry: { storeId: "s", storeCode: "TBT", table: null },
    orderingBlock: null,
    storeMessage: null,
    addCartLine: vi.fn(),
    showToast: vi.fn(),
    updateLineQuantity: vi.fn(),
    updateLineNote: vi.fn(),
    setServiceMode: () => undefined,
    quickAdd: () => undefined,
    quickRemove: () => undefined,
  };
}

describe("the cart after the server reprices it (#520)", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    requestQuote.mockReset();
    order.value = context();
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  let commits = 0;
  async function showAndQuote() {
    commits = 0;
    await act(async () => root!.render(createElement(Profiler, { id: "cart", onRender: () => void (commits += 1) }, createElement(CartExperience))));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
  }

  it("shows the server's line price and subtotal when they differ from the cart's, and says prices changed", async () => {
    requestQuote.mockResolvedValue({ ok: true, value: quote(27000) });
    await showAndQuote();
    expect(requestQuote).toHaveBeenCalledTimes(1);
    const text = host.textContent ?? "";
    expect(host.querySelector(".cart-line strong")?.textContent).toContain("Rp27.000");
    expect(text).not.toContain("Rp25.000");
    expect(text).toContain(copy.linePricesUpdated);
  });

  it("keeps the cart's own prices, with no notice, no second request and no extra render, when the server agrees", async () => {
    requestQuote.mockResolvedValue({ ok: true, value: quote(25000) });
    await act(async () => root!.render(createElement(Profiler, { id: "cart", onRender: () => void (commits += 1) }, createElement(CartExperience))));
    const beforeQuote = commits;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(commits).toBe(beforeQuote);
    expect(requestQuote).toHaveBeenCalledTimes(1);
    const text = host.textContent ?? "";
    expect(host.querySelector(".cart-line strong")?.textContent).toContain("Rp25.000");
    expect(text).not.toContain(copy.linePricesUpdated);
  });

  /** The guest taps + or − on the cart: the lines change and the next quote is not back yet. */
  async function changeLines(lines: CartLine[]) {
    order.value = context(lines);
    // The same tree as `showAndQuote`, so the cart stays mounted as it does on the page.
    await act(async () => root!.render(createElement(Profiler, { id: "cart", onRender: () => void (commits += 1) }, createElement(CartExperience))));
  }
  const shownLineTotals = () => [...host.querySelectorAll(".cart-line .cart-line__actions > strong")].map((el) => el.textContent);

  it("keeps the server's unit price while the next quote is on its way, so + never flashes the old price (#525 QA N1)", async () => {
    requestQuote.mockResolvedValue({ ok: true, value: quote(27000) });
    await showAndQuote();
    requestQuote.mockReturnValue(new Promise(() => undefined));
    await changeLines([{ ...line, quantity: 3 }]);
    // 3 x the server's Rp13.500, not 3 x the cart's Rp12.500.
    expect(shownLineTotals()).toEqual(["Rp40.500"]);
    expect(host.querySelector(".checkout-dock__total strong")?.textContent).toBe("Rp40.500");
    expect(host.textContent).toContain(copy.linePricesUpdated);
  });

  it("prices a line the last quote never saw at the cart's own price until its quote comes (#525 QA N1)", async () => {
    requestQuote.mockResolvedValue({ ok: true, value: quote(27000) });
    await showAndQuote();
    requestQuote.mockReturnValue(new Promise(() => undefined));
    await changeLines([line, { ...line, id: "line-2", quantity: 1, note: "Tanpa gula" }]);
    expect(shownLineTotals()).toEqual(["Rp27.000", "Rp12.500"]);
  });
});

// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { OrderProvider, useOrder } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { cartStorageKey, serializeCart } = await import("@/lib/ordering/cart-storage");
const { getOrderingCopy } = await import("@/lib/ordering/copy");
const { getTenantBySlug } = await import("@/lib/tenancy/config");
import type { CartLine, MenuItem, OrderEntry } from "@/types/ordering";

/*
 * #525 QA N3: a saved cart line whose choices no longer fit the menu (an option gone, or taken more often
 * than Studio now allows) leaves the cart when the page loads. The guest is told which dish went.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const base = nostroFixtureMenu.menuItems.find((item) => item.available && item.modifierGroups.length === 0)!;
// The fixture menu has no customizations, so one dish gets a group that takes up to 3, with an option taken once.
const esTeh: MenuItem = {
  ...base, id: "es-teh-qa", name: "Es Teh QA",
  modifierGroups: [{ id: "g-topping", name: "Topping", helperText: "", minSelections: 0, maxSelections: 3, modifierOptions: [{ id: "o-a", name: "A", priceDeltaRupiah: 1000 }] }],
};
const menu = { ...nostroFixtureMenu, menuItems: [...nostroFixtureMenu.menuItems, esTeh] };
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
const copy = getOrderingCopy("id");

const dish = esTeh;
const group = dish.modifierGroups[0];
const option = group.modifierOptions[0];
const plainDish = base;

function lineOf(id: string, quantity: number | undefined): CartLine {
  return {
    id, tenantId: tenant.id, menuSnapshotId: menu.id, menuItemId: dish.id, menuItemName: dish.name, basePriceRupiah: dish.priceRupiah, quantity: 1, note: "",
    selectedModifierOptions: [
      { modifierGroupId: group.id, modifierGroupName: group.name, modifierOptionId: option.id, modifierOptionName: option.name, priceDeltaRupiah: option.priceDeltaRupiah, ...(quantity ? { quantity } : {}) },
    ],
  };
}
const plainLine: CartLine = {
  id: "plain", tenantId: tenant.id, menuSnapshotId: menu.id, menuItemId: plainDish.id, menuItemName: plainDish.name, basePriceRupiah: plainDish.priceRupiah,
  quantity: 1, note: "", selectedModifierOptions: [],
};

const seen: { current: ReturnType<typeof useOrder> | null } = { current: null };
function Probe() {
  const value = useOrder();
  useEffect(() => {
    seen.current = value;
  });
  return null;
}

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  vi.unstubAllGlobals();
});

async function load(lines: CartLine[]) {
  const key = cartStorageKey(tenant.id, entry.storeId, entry.table?.id);
  window.localStorage.setItem(key, serializeCart({ tenantId: tenant.id, serviceMode: null, lines }, null, Date.now()));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(OrderProvider, props, createElement(Probe))));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

describe("a saved cart whose choices changed on the menu (#525 QA N3)", () => {
  it("says which dish left the cart when that was its only line", async () => {
    // The menu takes this option once now, so a saved 2x no longer fits.
    await load([lineOf("over", 2)]);
    expect(seen.current!.cart.lines).toEqual([]);
    expect(seen.current!.toastMessage).toBe(copy.choicesChanged([dish.name]));
  });

  it("says so beside the lines that stay", async () => {
    await load([lineOf("over", 2), plainLine]);
    expect(seen.current!.cart.lines.map((l) => l.id)).toEqual(["plain"]);
    expect(seen.current!.toastMessage).toBe(copy.choicesChanged([dish.name]));
  });

  it("says nothing when every saved choice still fits", async () => {
    await load([lineOf("fits", undefined)]);
    expect(seen.current!.cart.lines.map((l) => l.id)).toEqual(["fits"]);
    expect(seen.current!.toastMessage).toBeNull();
  });
});

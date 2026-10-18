// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrderProvider, useOrder } from "@/components/ordering/OrderProvider";
import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import { cartStorageKey, serializeCart } from "@/lib/ordering/cart-storage";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { CartLine, OrderEntry } from "@/types/ordering";

/*
 * The guest provider's wiring of the store's maximum per dish (#272), rendered in a DOM: the notice for
 * a restored cart over the limit, in the guest's stored language, and no notice for an add that fills
 * the limit exactly. The rules themselves are tested in tests/cart-merge-pairing.test.ts.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const menu = nostroFixtureMenu;
const [dishA, dishB] = menu.menuItems.filter((item) => item.modifierGroups.length === 0 && item.available);
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null, maxQtyPerItem: 10 };

type Order = ReturnType<typeof useOrder>;
// What the page's components read from the provider, after each render.
const seen: { current: Order | null } = { current: null };
function Probe() {
  const value = useOrder();
  useEffect(() => {
    seen.current = value;
  });
  return null;
}
const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];

let root: Root | null = null;
let host: HTMLElement;

async function render() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(OrderProvider, props, createElement(Probe)));
  });
  // The cart and the language are read in animation frames after the first render.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

const line = (dish: typeof dishA, quantity: number, note = ""): CartLine => ({
  id: `line-${dish.id}-${note}`,
  tenantId: tenant.id,
  menuSnapshotId: menu.id,
  menuItemId: dish.id,
  menuItemName: dish.name,
  basePriceRupiah: dish.priceRupiah,
  quantity,
  selectedModifierOptions: [],
  note,
});

beforeEach(() => {
  window.localStorage.clear();
  seen.current = null;
  // Points are read once per page load; the demo answers with nothing.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  vi.unstubAllGlobals();
});

describe("the guest page and the store's maximum per dish", () => {
  it("names every dish over the limit when a saved cart comes back, in the guest's language, and keeps the cart as it was", async () => {
    // Saved before the store lowered its maximum to 10: 8 + 6 of one dish, 11 of another.
    const lines = [line(dishA, 8), line(dishA, 6, "tanpa es"), line(dishB, 11)];
    window.localStorage.setItem("servana-order-locale", "en");
    window.localStorage.setItem(
      cartStorageKey(tenant.id, entry.storeId, null),
      serializeCart({ tenantId: tenant.id, serviceMode: tenant.serviceModes[0] ?? null, lines }, null, Date.now()),
    );
    await render();
    expect(seen.current!.locale).toBe("en");
    expect(seen.current!.toastMessage).toBe(`Up to 10 per order for ${dishA.name} and ${dishB.name}. Lower it in your cart.`);
    // Never trimmed: the guest lowers it, and checkout refuses until then.
    expect(seen.current!.cart.lines.map((l) => l.quantity)).toEqual([8, 6, 11]);
  });

  it("says nothing for an add that fills the limit exactly, and refuses the next one whole with the dish's name", async () => {
    await render();
    const add = (quantity: number) => ({
      tenantId: tenant.id,
      menuSnapshotId: menu.id,
      menuItemId: dishA.id,
      menuItemName: dishA.name,
      basePriceRupiah: dishA.priceRupiah,
      quantity,
      selectedModifierOptions: [],
      note: "",
    });
    await act(async () => seen.current!.addCartLine(add(8)));
    await act(async () => seen.current!.addCartLine(add(2)));
    expect(seen.current!.toastMessage).toBeNull();
    expect(seen.current!.cart.lines.map((l) => l.quantity)).toEqual([10]);

    await act(async () => seen.current!.addCartLine(add(1)));
    expect(seen.current!.toastMessage).toBe(`Maksimal 10 ${dishA.name} per pesanan.`);
    expect(seen.current!.cart.lines.map((l) => l.quantity)).toEqual([10]);
  });
});

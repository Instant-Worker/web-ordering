// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrderProvider, useOrder } from "@/components/ordering/OrderProvider";
import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import { cartStorageKey, serializeCart } from "@/lib/ordering/cart-storage";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { CartLine, OrderEntry } from "@/types/ordering";

/*
 * Two tabs at the same table (#390): QA added Es Teh in tab A and Harga Nol in tab B, and after a reload
 * both tabs showed only Harga Nol: each tab kept its own cart in memory and the last one to save
 * overwrote the other. A tab now takes the cart another tab saved under the same key, so the second
 * add lands on top of the first, and the guest is told the cart changed.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const menu = nostroFixtureMenu;
const [dishA, dishB] = menu.menuItems.filter((item) => item.modifierGroups.length === 0 && item.available);
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: { id: "table-10", code: "10", area: null } };
const key = cartStorageKey(tenant.id, entry.storeId, entry.table!.id);
const copy = getOrderingCopy("id");

type Order = ReturnType<typeof useOrder>;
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
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));

async function render() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(OrderProvider, props, createElement(Probe))));
  await settle();
}

const line = (dish: typeof dishA, quantity: number): CartLine => ({
  id: `line-${dish.id}`,
  tenantId: tenant.id,
  menuSnapshotId: menu.id,
  menuItemId: dish.id,
  menuItemName: dish.name,
  basePriceRupiah: dish.priceRupiah,
  quantity,
  selectedModifierOptions: [],
  note: "",
});
/** Another tab's save; `known` is every line id that tab has held or read, as a tab writes it since #500. */
const saved = (lines: CartLine[], known?: string[]) =>
  serializeCart({ tenantId: tenant.id, serviceMode: tenant.serviceModes[0] ?? null, lines }, null, Date.now(), known);

/** What the browser does in this tab when another tab writes the same storage key. */
async function otherTabWrites(storageKey: string, value: string | null) {
  if (value === null) window.localStorage.removeItem(storageKey);
  else window.localStorage.setItem(storageKey, value);
  await act(async () => {
    window.dispatchEvent(new StorageEvent("storage", { key: storageKey, newValue: value, storageArea: window.localStorage }));
  });
  await settle();
}

beforeEach(() => {
  window.localStorage.clear();
  seen.current = null;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  vi.unstubAllGlobals();
});

describe("two tabs at the same table", () => {
  it("takes the cart another tab saved, so the next add keeps both dishes, and says the cart changed", async () => {
    await render();
    await otherTabWrites(key, saved([line(dishA, 1)]));
    expect(seen.current!.cart.lines.map((l) => [l.menuItemId, l.quantity])).toEqual([[dishA.id, 1]]);
    expect(seen.current!.toastMessage).toBe(copy.cartChangedInOtherTab);
    // This tab adds its own dish on top of the other tab's.
    await act(async () => seen.current!.quickAdd(menu, dishB));
    await settle();
    const stored = JSON.parse(window.localStorage.getItem(key)!) as { cart: { lines: CartLine[] } };
    expect(stored.cart.lines.map((l) => l.menuItemId).sort()).toEqual([dishA.id, dishB.id].sort());
  });

  it("empties when another tab sent the order or emptied the cart, so the cart is not sent twice", async () => {
    window.localStorage.setItem(key, saved([line(dishA, 2)]));
    await render();
    expect(seen.current!.cart.lines).toHaveLength(1);
    await otherTabWrites(key, null);
    expect(seen.current!.cart.lines).toEqual([]);
  });

  it("ignores another table's or store's cart, and a write that changes nothing", async () => {
    window.localStorage.setItem(key, saved([line(dishA, 2)]));
    await render();
    await otherTabWrites(cartStorageKey(tenant.id, entry.storeId, "table-11"), saved([line(dishB, 1)]));
    expect(seen.current!.cart.lines.map((l) => l.menuItemId)).toEqual([dishA.id]);
    await act(async () => seen.current!.dismissToast());
    await otherTabWrites(key, saved([line(dishA, 2)]));
    expect(seen.current!.toastMessage).toBeNull();
  });

  it("keeps its cart when another tab saved one whose lines this page cannot read, and says nothing (#390 review)", async () => {
    window.localStorage.setItem(key, saved([line(dishA, 2)]));
    await render();
    await act(async () => seen.current!.dismissToast());
    const unknown = { ...line(dishB, 1), menuItemId: "dish-not-on-this-menu" };
    await otherTabWrites(key, saved([unknown]));
    expect(seen.current!.cart.lines.map((l) => [l.menuItemId, l.quantity])).toEqual([[dishA.id, 2]]);
    expect(seen.current!.toastMessage).toBeNull();
  });

  it("keeps both dishes when two tabs add at the same moment, and still drops a line the other tab removed (#390 review)", async () => {
    await render();
    // This tab adds dish A; before its save reaches the other tab, the other tab saves its own add of dish B.
    await act(async () => seen.current!.quickAdd(menu, dishA));
    await settle();
    await otherTabWrites(key, saved([line(dishB, 1)]));
    expect(seen.current!.cart.lines.map((l) => l.menuItemId).sort()).toEqual([dishA.id, dishB.id].sort());
    // Both tabs now hold both lines; the other tab removes dish B.
    const both = seen.current!.cart.lines;
    await otherTabWrites(key, saved(both));
    await otherTabWrites(key, saved(both.filter((l) => l.menuItemId === dishA.id)));
    expect(seen.current!.cart.lines.map((l) => l.menuItemId)).toEqual([dishA.id]);
  });

  it("drops a line this tab added once the other tab, having read it, removes it, and does not write it back (#500 review)", async () => {
    await render();
    // This tab adds dish A and saves it; the other tab reads it, adds dish B, then removes dish A.
    await act(async () => seen.current!.quickAdd(menu, dishA));
    await settle();
    const mine = seen.current!.cart.lines[0];
    await otherTabWrites(key, saved([line(dishB, 1)], [mine.id, line(dishB, 1).id]));
    expect(seen.current!.cart.lines.map((l) => l.menuItemId)).toEqual([dishB.id]);
    const stored = JSON.parse(window.localStorage.getItem(key)!) as { cart: { lines: CartLine[] } };
    expect(stored.cart.lines.map((l) => l.menuItemId)).toEqual([dishB.id]);
  });

  it("writes the ids it has known with its cart, so the other tab can tell a removal from an add it never saw (#500 review)", async () => {
    await render();
    await otherTabWrites(key, saved([line(dishB, 1)]));
    await act(async () => seen.current!.quickAdd(menu, dishA));
    await settle();
    const stored = JSON.parse(window.localStorage.getItem(key)!) as { known?: string[]; cart: { lines: CartLine[] } };
    expect(new Set(stored.known)).toEqual(new Set(stored.cart.lines.map((l) => l.id)));
  });
});

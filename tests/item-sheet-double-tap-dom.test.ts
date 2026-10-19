// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The fly-to-cart dot only decorates; the sheet's own exit timing is what the bug lives in.
vi.mock("@/components/ordering/motion", async (importActual) => ({
  ...(await importActual<typeof import("@/components/ordering/motion")>()),
  flyToCart: () => {},
}));
// The guest without reduced motion, whose sheet stays on screen while it slides away.
vi.mock("@/lib/motion", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/motion")>()),
  prefersReducedMotion: () => false,
}));

const { ItemSheet } = await import("@/components/ordering/ItemSheet");
const { OrderProvider, useOrder } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");
import type { OrderEntry } from "@/types/ordering";

/*
 * #376: a quick double tap on "Tambah · Rp…" put the dish in the cart twice, because the button stays
 * live while the sheet slides away. One tap, one add, however fast the second tap comes.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const menu = nostroFixtureMenu;
const dish = menu.menuItems.find((item) => item.modifierGroups.length === 0 && item.available)!;
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];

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

describe("adding a dish from its sheet (#376)", () => {
  it("adds it once when the guest taps Tambah twice in quick succession", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(OrderProvider, props, createElement(ItemSheet, { menu, item: dish, onClose: () => {} }), createElement(Probe)));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const add = host.querySelector<HTMLButtonElement>(".item-sheet__footer .primary-button")!;
    await act(async () => add.click());
    // The second tap lands while the sheet is still sliding away.
    await act(async () => add.click());
    await act(async () => add.click());

    expect(seen.current!.cart.lines.map((line) => [line.menuItemId, line.quantity])).toEqual([[dish.id, 1]]);
  });
});

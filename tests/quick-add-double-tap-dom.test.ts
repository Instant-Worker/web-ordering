// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The fly-to-cart dot only decorates.
vi.mock("@/components/ordering/motion", async (importActual) => ({
  ...(await importActual<typeof import("@/components/ordering/motion")>()),
  flyToCart: () => {},
}));

const { DishAddControl, QUICK_ADD_REPEAT_MS } = await import("@/components/ordering/OrderControls");
const { OrderProvider, useOrder } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");
import type { OrderEntry } from "@/types/ordering";

/*
 * Follow-up to #376 (Hermes on #440): a dish without customizations is added straight from its menu
 * card, and "Tambah" turns into the stepper under the finger, so the second tap of a double tap hit "+"
 * and the cart got 2. The repeat is dropped; a deliberate "+" a moment later still adds.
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
let now = 1_000_000;

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const quantity = () => seen.current!.cart.lines.filter((line) => line.menuItemId === dish.id).reduce((sum, line) => sum + line.quantity, 0);
// The control's one live add button: "Tambah" before the first add, the stepper's "+" after it.
const addButton = () =>
  host.querySelector<HTMLButtonElement>(".dish-add") ?? host.querySelector<HTMLButtonElement>(".dish-stepper button:last-child")!;

describe("adding a dish from its menu card (#376 follow-up)", () => {
  it("counts a double tap once, and a deliberate second tap a moment later twice", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(OrderProvider, props, createElement(DishAddControl, { menu, menuItem: dish, onCustomize: () => {} }), createElement(Probe)));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    await act(async () => addButton().click());
    now += 80; // the second tap of a double tap, on the stepper that replaced "Tambah"
    await act(async () => addButton().click());
    expect(quantity()).toBe(1);

    now += QUICK_ADD_REPEAT_MS;
    await act(async () => addButton().click());
    expect(quantity()).toBe(2);
  });

  it("counts every fast tap on the stepper's +, once the stepper is showing (#457 review)", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(OrderProvider, props, createElement(DishAddControl, { menu, menuItem: dish, onCustomize: () => {} }), createElement(Probe)));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    await act(async () => addButton().click());
    now += QUICK_ADD_REPEAT_MS;
    for (let tap = 0; tap < 3; tap += 1) {
      now += 80;
      await act(async () => addButton().click());
    }
    expect(quantity()).toBe(4);
  });
});

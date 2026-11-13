// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The guest who asks for reduced motion: a sheet closes at once, so the test needs no timers.
vi.mock("@/lib/motion", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/motion")>()),
  prefersReducedMotion: () => true,
}));

const { ItemSheet } = await import("@/components/ordering/ItemSheet");
const { OrderProvider } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");
import type { OrderEntry } from "@/types/ordering";

/*
 * #377: the item sheet and the table-service confirmation are modal (aria-modal), so Tab must stay
 * inside them, and closing one must give focus back to the control that opened it. The shared Dialog
 * (Radix) does both; the item sheet is driven end to end here.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = (shiftKey = false) => {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
};

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("the item sheet (#377)", () => {
  const tenant = getTenantBySlug("nostro-cafe")!;
  const menu = nostroFixtureMenu;
  const dish = menu.menuItems.find((item) => item.modifierGroups.length === 0 && item.available)!;
  const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
  const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];

  function Page() {
    const [open, setOpen] = useState(false);
    return createElement(
      "div",
      null,
      createElement("button", { type: "button", id: "opener", onClick: () => setOpen(true) }, `Lihat ${dish.name}`),
      open ? createElement(ItemSheet, { menu, item: dish, onClose: () => setOpen(false) }) : null,
    );
  }

  it("keeps Tab inside while open and gives focus back to the dish's button when closed", async () => {
    root = createRoot(host);
    await act(async () => root!.render(createElement(OrderProvider, props, createElement(Page))));
    const opener = host.querySelector<HTMLButtonElement>("#opener")!;
    opener.focus();
    await act(async () => opener.click());

    const sheet = host.querySelector<HTMLElement>('[role="dialog"]')!;
    const close = sheet.querySelector<HTMLButtonElement>(".item-sheet__close")!;
    expect(document.activeElement).toBe(close);
    const controls = [...sheet.querySelectorAll<HTMLElement>("button:not(:disabled), textarea, input")];
    controls.at(-1)!.focus();
    tab();
    expect(document.activeElement).toBe(close);
    tab(true);
    expect(document.activeElement).toBe(controls.at(-1));

    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    // Radix hands focus back on the next tick after the dialog unmounts.
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    expect(document.activeElement).toBe(opener);
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/motion", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/motion")>()),
  prefersReducedMotion: () => true,
}));

const { ItemSheet } = await import("@/components/ordering/ItemSheet");
const { OrderProvider } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");
import type { OrderEntry, OrderingAvailability } from "@/types/ordering";

/* #1184: with no way to pay, the dish sheet's button read "Belum bisa dipesan" and said nothing else. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const menu = nostroFixtureMenu;
const dish = menu.menuItems.find((item) => item.modifierGroups.length === 0 && item.available)!;
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
});

async function sheet(ordering: OrderingAvailability) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const props = { tenant, menu, entry, ordering } as unknown as Parameters<typeof OrderProvider>[0];
  await act(async () => {
    root!.render(createElement(OrderProvider, props, createElement(ItemSheet, { menu, item: dish, onClose: () => {} })));
  });
}

describe("the dish sheet says why it cannot take the order (#1184)", () => {
  it("shows the store's own sentence beside the disabled button when no payment method works", async () => {
    await sheet({ mode: "order", open: false, reason: "no_payment" });
    const button = host.querySelector<HTMLButtonElement>(".item-sheet__footer .primary-button")!;
    expect(button.disabled).toBe(true);
    const note = host.querySelector("#item-block-note")!;
    expect(note.textContent).toContain("belum menerima pesanan online");
    expect(button.getAttribute("aria-describedby")).toBe("item-block-note");
  });

  it("shows no note when ordering is open", async () => {
    await sheet({ mode: "order", open: true });
    expect(host.querySelector("#item-block-note")).toBeNull();
  });
});

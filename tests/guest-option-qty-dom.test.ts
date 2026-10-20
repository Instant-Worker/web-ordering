// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/ordering/motion", async (importActual) => ({
  ...(await importActual<typeof import("@/components/ordering/motion")>()),
  flyToCart: () => {},
}));

const { ItemSheet } = await import("@/components/ordering/ItemSheet");
const { OrderProvider, useOrder } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");
import type { MenuItem, OrderEntry } from "@/types/ordering";

/*
 * #447 on the item sheet: an option Studio marks "Langsung terpilih" is picked when the sheet opens and
 * counted in the add button's price; one Studio lets be taken 3 times gets a "−"/"+" that stops at 3.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tenant = getTenantBySlug("nostro-cafe")!;
const menu = nostroFixtureMenu;
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];

const base = {
  tenantId: menu.tenantId, categoryId: "c", section: "Minuman", artworkTone: "sage", imageSrc: "", imageSource: "MERCHANT",
  hasDishPhoto: false, animationVariant: "drift", available: true,
} as const;
const esTeh: MenuItem = {
  ...base, id: "es-teh-qa", name: "Es Teh QA", imageAlt: "Es Teh QA", priceRupiah: 10000,
  modifierGroups: [
    {
      id: "g-batas", name: "Batas QA", helperText: "", minSelections: 0, maxSelections: 50,
      modifierOptions: [
        { id: "o-a", name: "A", priceDeltaRupiah: 1000, maxQty: 3 },
        { id: "o-b", name: "B", priceDeltaRupiah: 0 },
      ],
    },
  ],
};
const mie: MenuItem = {
  ...base, id: "mie-qa", name: "Mie Goreng QA", imageAlt: "Mie Goreng QA", priceRupiah: 20000,
  modifierGroups: [
    {
      id: "g-saus", name: "Saus QA", helperText: "", minSelections: 0, maxSelections: 2,
      modifierOptions: [
        { id: "o-kecap", name: "Kecap QA", priceDeltaRupiah: 1500, isDefault: true },
        { id: "o-sambal", name: "Sambal QA", priceDeltaRupiah: 1000 },
      ],
    },
  ],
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

async function open(item: MenuItem) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(OrderProvider, props, createElement(ItemSheet, { menu, item, onClose: () => {} }), createElement(Probe)));
  });
}

const checkbox = (name: string) =>
  [...host.querySelectorAll<HTMLLabelElement>(".modifier-option")].find((label) => label.querySelector("strong")?.textContent === name)!.querySelector("input")!;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
/** What a screen reader hears when the count changes: the live region's text (#525 QA N2). */
const count = () => host.querySelector(".modifier-option__qty [aria-live='polite'] .sr-only")?.textContent?.trim();
const addButton = () => host.querySelector<HTMLButtonElement>(".item-sheet__footer .primary-button")!;

describe("Studio's per-option settings on the item sheet (#447)", () => {
  it("opens with the option Studio marks preselected, counted in the price", async () => {
    await open(mie);
    expect(checkbox("Kecap QA").checked).toBe(true);
    expect(addButton().textContent).toContain("Rp21.500");
    // Reverse: an option Studio does not mark stays unpicked.
    expect(checkbox("Sambal QA").checked).toBe(false);
  });

  it("lets the guest take A up to 3 times and not 4, and the cart line carries it", async () => {
    await open(esTeh);
    expect(host.textContent).toContain("Bisa sampai 3×");
    expect(button("Tambah A")).toBeNull();
    await act(async () => checkbox("A").click());
    const more = button("Tambah A")!;
    await act(async () => more.click());
    await act(async () => more.click());
    expect(count()).toBe("A 3×");
    expect(more.disabled).toBe(true);
    await act(async () => more.click());
    expect(count()).toBe("A 3×");
    expect(addButton().textContent).toContain("Rp13.000");

    await act(async () => addButton().click());
    const [line] = seen.current!.cart.lines;
    expect(line.selectedModifierOptions).toMatchObject([{ modifierOptionId: "o-a", quantity: 3 }]);
  });

  it("gives an option Studio lets be taken once no count of its own", async () => {
    await open(esTeh);
    await act(async () => checkbox("B").click());
    expect(button("Tambah B")).toBeNull();
    expect(button("Kurangi B")).toBeNull();
  });

  it("announces each change of the count, by option name (#525 QA N2)", async () => {
    await open(esTeh);
    await act(async () => checkbox("A").click());
    const live = host.querySelector(".modifier-option__qty [aria-live='polite']")!;
    expect(live.getAttribute("aria-atomic")).toBe("true");
    expect(count()).toBe("A 1×");
    await act(async () => button("Tambah A")!.click());
    expect(count()).toBe("A 2×");
    await act(async () => button("Kurangi A")!.click());
    expect(count()).toBe("A 1×");
  });

  it("gives the option's − and + a 44 by 44 target (#525 QA N2)", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    // Two classes: a lone .modifier-option__qty rule would lose to .quantity-control--compact further down.
    const rule = css.match(/\.quantity-control\.modifier-option__qty button \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/min-width:\s*44px/);
    expect(rule).toMatch(/min-height:\s*44px/);
  });
});

// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuItem, ModifierGroup, OrderEntry } from "@/types/ordering";

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));
const push = vi.fn();
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push, back: () => undefined }) }));

const { MenuExperience } = await import("@/components/ordering/MenuExperience");
const { OrderProvider } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { sampleMatches } = await import("@/lib/ordering/kak-servi-sample");
const { getTenantBySlug } = await import("@/lib/tenancy/config");

/* ROB-03: Kak Servi's button and chat sheet add to the one cart and hand checkout to the existing page. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const level: ModifierGroup = {
  id: "level", name: "Level", helperText: "", minSelections: 1, maxSelections: 1,
  modifierOptions: [{ id: "l1", name: "Level 1", priceDeltaRupiah: 0 }],
};
const base = nostroFixtureMenu.menuItems.find((item) => item.available)!;
const plain: MenuItem = { ...base, id: "plain", name: "Es Teh Manis", priceRupiah: 8000, modifierGroups: [], hasDishPhoto: false, promo: undefined };
const picky: MenuItem = { ...base, id: "picky", name: "Mie Pedas", priceRupiah: 20000, modifierGroups: [level], hasDishPhoto: false, promo: undefined };
const gone: MenuItem = { ...plain, id: "gone", name: "Es Teh Habis", available: false };
const menu = { ...nostroFixtureMenu, menuItems: [plain, picky, gone], featuredMenuItemIds: ["plain"] };
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
const tenant = getTenantBySlug("nostro-cafe")!;

describe("Kak Servi avatar", () => {
  it.each(["terang", "gelap"])("%s carries no metadata, script or external reference", (name) => {
    expect(readFileSync(`public/brand/kak-servi-${name}.svg`, "utf8")).not.toMatch(/c2pa|<metadata|<script|<image|href=|onload|<!--/i);
  });
});

describe("sample matches", () => {
  it("finds available dishes by a shared word and never a sold-out one", () => {
    expect(sampleMatches(menu, "mau es teh dong").map((item) => item.id)).toEqual(["plain"]);
    expect(sampleMatches(menu, "ab")).toEqual([]);
  });
});

describe("Kak Servi chat", () => {
  let root: Root;
  let host: HTMLElement;

  beforeEach(() => {
    window.localStorage.clear();
    push.mockClear();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(kakServi: boolean) {
    const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(MenuExperience as (props: { kakServi: boolean }) => ReactNode, { kakServi }))));
  }
  const click = (element: Element | null) => act(async () => void (element as HTMLElement).click());
  const fab = () => host.querySelector<HTMLButtonElement>(".kak-servi-fab");
  const type = async (value: string) => {
    const field = host.querySelector<HTMLInputElement>(".kak-servi__form input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void host.querySelector(".kak-servi__form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  };

  it("draws no button while the switch is off", async () => {
    await render(false);
    expect(fab()).toBeNull();
  });

  it("opens from the button, names its controls, and gives focus back when it closes", async () => {
    await render(true);
    fab()!.focus();
    await click(fab());
    const dialog = host.querySelector("[role=dialog].kak-servi")!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toContain("Asisten AI");
    expect(host.querySelector("[role=log]")?.getAttribute("aria-live")).toBe("polite");
    expect(host.querySelector(".kak-servi__form input")?.getAttribute("aria-label")).toBe("Ketik nama menu");
    expect(document.body.style.overflow).toBe("hidden");
    await click(host.querySelector("button[aria-label='Tutup Kak Servi']"));
    expect(document.body.style.overflow).toBe("");
    expect(host.querySelector(".kak-servi")).toBeNull();
    expect(document.activeElement).toBe(fab());
  });

  it("adds and removes a plain dish through the shared cart, and says so when nothing matches", async () => {
    await render(true);
    await click(fab());
    await type("es teh");
    const card = host.querySelector(".kak-servi__dish")!;
    expect(card.textContent).toContain("Es Teh Manis");
    await click(card.querySelector("button"));
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("1 item");
    // A second tap right after "Tambah" is dropped on purpose (#376), so let a second pass first.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    await click([...card.querySelectorAll("button")].at(-1)!);
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("2 item");
    await type("zzzzz");
    expect(host.querySelector(".kak-servi__message--kak:last-child")?.textContent).toContain("belum saya temukan");
  });

  it("opens the item sheet for a dish with required choices and adds nothing yet", async () => {
    await render(true);
    await click(fab());
    await type("mie");
    await click(host.querySelector(".kak-servi__dish button"));
    expect(host.querySelector(".item-sheet[role=dialog]")).not.toBeNull();
    expect(host.querySelector(".kak-servi")?.getAttribute("aria-hidden")).toBe("true");
    expect(host.querySelector(".kak-servi__cart")?.textContent).toContain("Keranjang masih kosong");
  });

  it("keeps checkout disabled on an empty cart and sends to the existing checkout page otherwise", async () => {
    await render(true);
    await click(fab());
    const checkout = () => host.querySelector<HTMLButtonElement>(".kak-servi__cart .primary-button")!;
    expect(checkout().disabled).toBe(true);
    await click(host.querySelector(".kak-servi__chips button"));
    await click(host.querySelector(".kak-servi__dish button"));
    await click(checkout());
    expect(push).toHaveBeenCalledWith(`/order/${tenant.slug}/checkout`);
  });
});

// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CartLine, MenuItem, ModifierGroup, ModifierOption, OrderEntry } from "@/types/ordering";

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));

const { CartExperience } = await import("@/components/ordering/CartExperience");
const { OrderProvider, useOrder } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { formatIdr } = await import("@/lib/ordering/cart");
const { getTenantBySlug } = await import("@/lib/tenancy/config");

/* ORD2-12e: the cart of UI v2 summarises tiered choices by group, flags a line that lacks a pick, and changes choices in the item sheet. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const option = (id: string, extra: Partial<ModifierOption> = {}): ModifierOption => ({ id, name: id, priceDeltaRupiah: 0, ...extra });
const group = (id: string, min: number, max: number, modifierOptions: ModifierOption[]): ModifierGroup => ({ id, name: id, helperText: "", minSelections: min, maxSelections: max, modifierOptions });

const extra = group("Extra", 0, 1, [option("Keju")]);
const pedas = group("Pedas", 1, 1, [option("Level1", { modifierGroups: [extra] }), option("Level2", { priceDeltaRupiah: 2000 })]);
const sambal = group("Sambal", 1, 1, [option("Matah", { modifierGroups: [pedas] })]);
const potongan = group("Potongan", 1, 1, [option("Paha", { modifierGroups: [sambal] })]);
const groups: ModifierGroup[] = [
  group("Topping", 1, 3, [option("Boba", { maxQty: 2, priceDeltaRupiah: 3000 }), option("Jelly")]),
  group("Lauk", 1, 1, [option("Ayam", { modifierGroups: [potongan] }), option("Tempe")]),
];

const tenant = getTenantBySlug("nostro-cafe")!;
const base = nostroFixtureMenu.menuItems.find((item) => item.available)!;
const dish: MenuItem = { ...base, id: "dish-tiered", name: "Nasi Ayam", modifierGroups: groups, hasDishPhoto: false };
const plainDish: MenuItem = { ...base, id: "dish-plain", name: "Es Teh", modifierGroups: [], hasDishPhoto: false };
const menu = { ...nostroFixtureMenu, menuItems: [dish, plainDish] };
const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };

const pick = (groupId: string, optionId: string, extra: Partial<CartLine["selectedModifierOptions"][number]> = {}) => ({
  modifierGroupId: groupId, modifierGroupName: groupId, modifierOptionId: optionId, modifierOptionName: optionId,
  priceDeltaRupiah: optionId === "Boba" ? 3000 : optionId === "Level2" ? 2000 : 0, ...extra,
});
const lineOf = (item: MenuItem, selected: CartLine["selectedModifierOptions"], quantity = 1): Omit<CartLine, "id"> => ({
  tenantId: tenant.id, menuSnapshotId: menu.id, menuItemId: item.id, menuItemName: item.name, basePriceRupiah: item.priceRupiah, quantity, selectedModifierOptions: selected, note: "",
});

/** Complete: Boba x2 and Jelly, Ayam > Paha > Matah > Level2. */
const complete = [
  pick("Topping", "Boba", { quantity: 2 }),
  pick("Topping", "Jelly"),
  pick("Lauk", "Ayam"),
  pick("Potongan", "Paha", { parentOptionIds: ["Ayam"] }),
  pick("Sambal", "Matah", { parentOptionIds: ["Ayam", "Paha"] }),
  pick("Pedas", "Level2", { parentOptionIds: ["Ayam", "Paha", "Matah"] }),
];
/** Pedas missing under Matah, as after the menu changed under a saved cart. */
const incomplete = complete.slice(0, 5);

describe("the cart of UI v2", () => {
  let root: Root;
  let host: HTMLElement;
  const seen: { current: ReturnType<typeof useOrder> | null } = { current: null };
  function Probe() {
    const value = useOrder();
    useEffect(() => {
      seen.current = value;
    });
    return null;
  }

  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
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
  });

  async function render(lines: Omit<CartLine, "id">[], uiVersion?: "classic" | "v2") {
    const props = { tenant, menu, entry, ordering: { mode: "order", open: true }, uiVersion } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(Probe), createElement(CartExperience))));
    await act(async () => lines.forEach((line) => seen.current!.addCartLine(line)));
  }
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 40))));
  const tap = async (element: Element) => {
    await act(async () => (element as HTMLElement).click());
    await settle();
  };
  const input = (name: string) => [...host.querySelectorAll("label")].find((label) => label.querySelector("strong")?.textContent === name)!.querySelector("input")!;
  const editButton = () => host.querySelector<HTMLButtonElement>(".v2-cart-line__edit");
  const rows = () => [...host.querySelectorAll(".v2-cart-choices li")].map((li) => li.textContent?.replace(/\s+/g, " ").trim());

  it("sums a tiered line up by group, with a count for an option taken more than once", async () => {
    await render([lineOf(dish, complete)], "v2");
    expect(rows()).toEqual(["Topping › : Boba ×2, Jelly", "Lauk › : Ayam", "Potongan › : Paha", "Sambal › : Matah", "Pedas › : Level2"]);
    expect([...host.querySelectorAll(".v2-cart-choices li")].map((li) => li.getAttribute("data-depth"))).toEqual(["0", "0", "1", "2", "3"]);
    // The arrow is for the eye; a reader hears "Topping: Boba ×2, Jelly".
    expect(host.querySelector(".v2-cart-choices li [aria-hidden='true']")?.textContent).toBe(" › ");
    expect(host.querySelector(".v2-cart-line__missing")).toBeNull();
  });

  it("sets each row's indent from its level, so a fifth level steps in further than a fourth", async () => {
    const deep = [...complete, pick("Extra", "Keju", { parentOptionIds: ["Ayam", "Paha", "Matah", "Level2"] })];
    await render([lineOf(dish, deep)], "v2");
    const depths = [...host.querySelectorAll<HTMLElement>(".v2-cart-choices li")].map((li) => li.style.getPropertyValue("--depth"));
    expect(depths).toEqual(["0", "0", "1", "2", "3", "4"]);
  });

  it("keeps the classic list and gives classic no edit button or marker", async () => {
    for (const version of ["classic", undefined] as const) {
      await render([lineOf(dish, incomplete)], version);
      expect(host.querySelector(".v2-cart-choices")).toBeNull();
      expect(host.querySelector(".picked-options")).not.toBeNull();
      expect(editButton()).toBeNull();
      expect(host.querySelector(".v2-cart-line__missing")).toBeNull();
      window.localStorage.clear();
    }
  });

  it("flags a line whose group still needs a pick, names it, and offers the change in the same button", async () => {
    await render([lineOf(dish, incomplete), lineOf(plainDish, [])], "v2");
    const flag = host.querySelector(".v2-cart-line__missing");
    expect(flag?.textContent).toBe("Belum lengkapPilih 1 lagi di Pedas");
    expect(flag?.getAttribute("role")).toBe("status");
    expect(editButton()?.className).toContain("v2-cart-line__edit--needed");
    expect(editButton()?.getAttribute("aria-label")).toBe("Ubah pilihan untuk Nasi Ayam");
    // A dish without customizations has nothing to change.
    expect(host.querySelectorAll(".v2-cart-line__edit")).toHaveLength(1);
  });

  it("opens the line's choices in the item sheet with its steps, and saves them back to the same line", async () => {
    await render([lineOf(dish, incomplete, 2)], "v2");
    await tap(editButton()!);
    const save = () => host.querySelector<HTMLButtonElement>(".item-sheet__footer .primary-button")!;
    expect(host.querySelector(".item-sheet")).not.toBeNull();
    // Opens on the picks already made, with the quantity left to the cart.
    expect(input("Boba").checked).toBe(true);
    expect(host.querySelector(".item-sheet .quantity-control")).toBeNull();
    expect(host.querySelector("#item-note")).toBeNull();
    expect(save().textContent).toBe("Pilih 1 lagi di Pedas");
    // The deep group is a step, the same one the dish sheet draws.
    await tap(host.querySelector('button[aria-label="Atur pilihan untuk Matah"]')!);
    expect(host.querySelector(".v2-step__count")?.textContent).toBe("Langkah 2 dari 3");
    await tap(input("Level2"));
    await tap(host.querySelector(".item-sheet__footer--step .primary-button")!);
    expect(save().textContent).toBe("Simpan perubahan");
    // The running total is the line's: its price with the picks, for the quantity the cart holds.
    expect(host.querySelector(".item-sheet__total strong")?.textContent).toBe(formatIdr((dish.priceRupiah + 3000 * 2 + 2000) * 2));

    await tap(save());
    await settle();
    await settle();
    expect(host.querySelector(".item-sheet")).toBeNull();
    const [line] = seen.current!.cart.lines;
    expect(seen.current!.cart.lines).toHaveLength(1);
    expect(line.quantity).toBe(2);
    expect(line.selectedModifierOptions.map((o) => o.modifierOptionId)).toEqual(["Boba", "Jelly", "Ayam", "Paha", "Matah", "Level2"]);
    expect(line.selectedModifierOptions[0].quantity).toBe(2);
    expect(host.querySelector(".v2-cart-line__missing")).toBeNull();
    expect(rows().at(-1)).toBe("Pedas › : Level2");
  });

  it("refuses to save while a group is short, and takes the guest to it", async () => {
    await render([lineOf(dish, incomplete)], "v2");
    await tap(editButton()!);
    await tap(host.querySelector<HTMLButtonElement>(".item-sheet__footer .primary-button")!);
    expect(host.querySelector(".item-sheet")).not.toBeNull();
    expect(host.querySelector(".v2-group__message--error")?.textContent).toBe("Pilih 1");
    expect(seen.current!.cart.lines[0].selectedModifierOptions).toHaveLength(incomplete.length);
  });

  it("puts focus on the twin's button when saving merges the line into another one", async () => {
    // Same dish and choices as `other` once Level2 is picked; `incomplete` lacks it.
    await render([lineOf(dish, incomplete, 1), lineOf(dish, complete, 2)], "v2");
    const [first, second] = seen.current!.cart.lines;
    await tap(host.querySelector<HTMLButtonElement>(`#edit-choices-${first.id}`)!);
    await tap(host.querySelector('button[aria-label="Atur pilihan untuk Matah"]')!);
    await tap(input("Level2"));
    await tap(host.querySelector(".item-sheet__footer--step .primary-button")!);
    await tap(host.querySelector(".item-sheet__footer .primary-button")!);
    await settle();
    await settle();
    expect(seen.current!.cart.lines).toHaveLength(1);
    expect(seen.current!.cart.lines[0].quantity).toBe(3);
    expect(document.activeElement?.id).toBe(`edit-choices-${second.id}`);
  });
});

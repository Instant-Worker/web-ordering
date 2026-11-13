// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuItem, ModifierGroup, ModifierOption, OrderEntry } from "@/types/ordering";

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("img", Object.fromEntries(Object.entries(props).filter(([key]) => !["fill", "priority", "unoptimized"].includes(key)))),
}));

const { ItemSheet } = await import("@/components/ordering/ItemSheet");
const { OrderProvider } = await import("@/components/ordering/OrderProvider");
const { nostroFixtureMenu } = await import("@/lib/catalog/fixture");
const { getTenantBySlug } = await import("@/lib/tenancy/config");

/* ORD2-12d: the customization sheet of UI v2. It shows counts, steppers, folds and steps. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const option = (id: string, extra: Partial<ModifierOption> = {}): ModifierOption => ({ id, name: id, priceDeltaRupiah: 0, ...extra });
const group = (id: string, min: number, max: number, modifierOptions: ModifierOption[]): ModifierGroup => ({ id, name: id, helperText: "", minSelections: min, maxSelections: max, modifierOptions });

const extra = group("Extra", 0, 1, [option("Keju")]);
const pedas = group("Pedas", 1, 1, [option("Level1", { modifierGroups: [extra] }), option("Level2")]);
const sambal = group("Sambal", 1, 1, [option("Matah", { modifierGroups: [pedas] })]);
const potongan = group("Potongan", 1, 1, [option("Paha", { modifierGroups: [sambal] })]);

const groups: ModifierGroup[] = [
  group("Topping", 3, 4, [option("A", { maxQty: 3 }), option("B"), option("C", { maxQty: 2 })]),
  group("Saus", 0, 1, [option("Mayo"), option("Sambal botol")]),
  group("Lauk", 1, 1, [option("Ayam", { modifierGroups: [potongan] }), option("Tempe")]),
];

describe("customization sheet", () => {
  let root: Root;
  let host: HTMLElement;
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

  async function render(modifierGroups: ModifierGroup[]) {
    const tenant = getTenantBySlug("nostro-cafe")!;
    const base = nostroFixtureMenu.menuItems.find((item) => item.available)!;
    const item: MenuItem = { ...base, modifierGroups, hasDishPhoto: false };
    const menu = { ...nostroFixtureMenu, menuItems: [item] };
    const entry: OrderEntry = { storeId: "store-1", storeCode: "TBT", table: null };
    const props = { tenant, menu, entry, ordering: { mode: "order", open: true } } as Parameters<typeof OrderProvider>[0];
    await act(async () => root.render(createElement(OrderProvider, props, createElement(ItemSheet, { menu, item, onClose() {} }))));
  }

  /** Lets a fold's frame and timer run. */
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 40))));
  const input = (name: string) => [...host.querySelectorAll("label")].find((label) => label.querySelector("strong")?.textContent === name)!.querySelector("input")!;
  const tap = async (element: Element) => {
    await act(async () => (element as HTMLElement).click());
    await settle();
  };
  const addButton = () => host.querySelector<HTMLButtonElement>(".item-sheet__footer .primary-button")!;
  const text = (selector: string) => host.querySelector(selector)?.textContent;

  it("counts units against the rule and names what is missing on the add button, with the total beside it", async () => {
    await render(groups);
    expect(host.querySelectorAll(".v2-group")).toHaveLength(3);
    expect(text(".v2-group__count")).toBe("Terpilih 0 dari 4");
    expect(host.querySelector(".v2-group__heading p")?.textContent).toBe("Pilih 3 sampai 4");
    expect(addButton().textContent).toBe("Pilih 3 lagi di Topping");
    expect(addButton().getAttribute("aria-disabled")).toBe("true");
    expect(host.querySelector(".item-sheet__total")?.textContent).toContain("Total");

    await tap(input("A"));
    await tap(input("B"));
    expect(text(".v2-group__count")).toBe("Terpilih 2 dari 4");
    expect(addButton().textContent).toBe("Pilih 1 lagi di Topping");
  });

  it("gives an option that can be taken more than once a stepper that stops at its own maximum and at the group's quota", async () => {
    await render(groups);
    await tap(input("A"));
    const plus = () => host.querySelector<HTMLButtonElement>('button[aria-label="Tambah A"]')!;
    await tap(plus());
    await tap(plus());
    expect(text(".v2-stepper")).toContain("A 3×");
    expect(text(".v2-group__count")).toBe("Terpilih 3 dari 4");
    // A's own maximum of 3 is reached, so "+" is quiet.
    expect(plus().disabled).toBe(true);
    // C may be taken twice but only one place is left in the group: its "+" stops there.
    await tap(input("C"));
    expect(text(".v2-group__count")).toBe("Terpilih 4 dari 4");
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Tambah C"]')!.disabled).toBe(true);
    // Added up, the three groups only wait for Lauk now.
    expect(addButton().textContent).toBe("Pilih 1 lagi di Lauk");
  });

  it("says why a full group refused a tap, in place, and drops the message on the next change", async () => {
    await render(groups);
    await tap(input("A"));
    await tap(host.querySelector('button[aria-label="Tambah A"]')!);
    await tap(host.querySelector('button[aria-label="Tambah A"]')!);
    await tap(input("B"));
    expect(text(".v2-group__count")).toBe("Terpilih 4 dari 4");
    // C is not picked and the group takes no more: the tap changes nothing and says why.
    await tap(input("C"));
    expect(input("C").checked).toBe(false);
    expect(text(".v2-group__message")).toBe("Pilih maksimal 4");
    expect(host.querySelector(".v2-group__message")?.getAttribute("role")).toBe("status");
    expect(host.querySelector(".v2-group")?.getAttribute("aria-describedby")).toBe(host.querySelector(".v2-group__message")?.id);
    // Letting go of B frees a place, and the message goes with the next change.
    await tap(input("B"));
    expect(host.querySelector(".v2-group__message")).toBeNull();
    await tap(input("C"));
    expect(input("C").checked).toBe(true);
  });

  it("empties an optional one-pick group by tapping its picked option again, and not a required one", async () => {
    await render(groups);
    await tap(input("Mayo"));
    expect(input("Mayo").checked).toBe(true);
    await tap(input("Mayo"));
    expect(input("Mayo").checked).toBe(false);
    await tap(input("Tempe"));
    await tap(input("Tempe"));
    expect(input("Tempe").checked).toBe(true);
  });

  it("shows a photo tile for every option when all have a photo, and the default picture for the one that has none", async () => {
    const photo = (id: string) => option(id, { images: [`/${id}.webp`] });
    await render([group("Isi", 0, 2, [photo("Bakso"), photo("Tahu")]), group("Tambah", 0, 2, [photo("Telur"), option("Mie")]), group("Polos", 0, 2, [option("Satu"), option("Dua")])]);
    const [tiles, mixed, plain] = [...host.querySelectorAll(".v2-group")];
    expect(tiles.querySelectorAll(".v2-tile")).toHaveLength(2);
    expect(tiles.querySelectorAll("img")).toHaveLength(2);
    expect(mixed.querySelector(".v2-tiles")).toBeNull();
    expect(mixed.querySelectorAll(".v2-media")).toHaveLength(2);
    expect(mixed.querySelectorAll("img")).toHaveLength(1);
    expect(mixed.querySelectorAll('svg[data-default-art="option"]')).toHaveLength(1);
    expect(mixed.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(plain.querySelector(".v2-media")).toBeNull();
    // The photo is decoration beside the name, so a reader hears the name once.
    expect(tiles.querySelector("img")?.getAttribute("alt")).toBe("");
  });

  it("draws the option picture of the option dish's category kind (ORD2-15b)", async () => {
    await render([group("Tambah", 0, 3, [option("Telur", { images: ["/telur.webp"] }), option("Es Teh", { artKind: "minuman_dingin" }), option("Kerupuk")])]);
    const kinds = [...host.querySelectorAll('svg[data-default-art="option"]')].map((svg) => svg.getAttribute("data-art-kind"));
    expect(kinds).toEqual(["ukuran", "umum"]);
  });

  it("shows the default option picture for a failed photo", async () => {
    await render([group("Isi", 0, 2, [option("Bakso", { images: ["/rusak.webp"] }), option("Tahu", { images: ["/tahu.webp"] })])]);
    await act(async () => host.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(host.querySelectorAll("img")).toHaveLength(1);
    expect(host.querySelector('svg[data-default-art="option"]')).not.toBeNull();
  });

  it("folds level 2 open under the picked option, draws level 3 inline and opens level 4 as a step with the way back", async () => {
    await render(groups);
    for (const name of ["A", "B", "C"]) await tap(input(name));
    await tap(input("Ayam"));
    const toggle = host.querySelector<HTMLButtonElement>(".v2-children__toggle")!;
    expect(toggle.textContent).toBe("Pilihan untuk Ayam");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await tap(input("Paha"));
    expect(host.querySelector("#modifier-Ayam__Paha__Sambal")).not.toBeNull();
    await tap(input("Matah"));
    // Level 4 is not drawn on the sheet: only the row that opens it.
    expect(host.querySelector("#modifier-Ayam__Paha__Matah__Pedas")).toBeNull();
    expect(addButton().textContent).toBe("Pilih 1 lagi di Pedas");

    const entry = host.querySelector<HTMLButtonElement>('button[aria-label="Atur pilihan untuk Matah"]')!;
    expect(entry.textContent).toContain("Belum lengkap");
    await tap(entry);
    expect(text(".v2-step__count")).toBe("Langkah 2 dari 3");
    expect(text("#item-step-title")).toBe("Matah");
    expect([...host.querySelectorAll(".v2-step__trail li")].map((li) => li.textContent)).toEqual([expect.any(String), "Ayam", "Paha"]);
    expect(document.activeElement?.id).toBe("item-step-title");
    expect(host.querySelector(".v2-group[data-level='1']")).toBeNull();

    // "Selesai" with Pedas empty stays, says so and names it.
    const done = () => host.querySelector<HTMLButtonElement>(".item-sheet__footer--step .primary-button")!;
    expect(done().textContent).toBe("Pilih 1 lagi di Pedas");
    await tap(done());
    expect(host.querySelector(".v2-step")).not.toBeNull();
    expect(host.querySelector(".v2-group__message--error")?.getAttribute("role")).toBe("alert");

    // Level 5 is one more step.
    await tap(input("Level1"));
    await tap(host.querySelector('button[aria-label="Atur pilihan untuk Level1"]')!);
    expect(text(".v2-step__count")).toBe("Langkah 3 dari 3");
    await tap(host.querySelector(".v2-step__back")!);
    expect(text(".v2-step__count")).toBe("Langkah 2 dari 3");
    expect(done().textContent).toBe("Selesai");
    await tap(done());
    expect(host.querySelector(".v2-step")).toBeNull();
    expect(addButton().textContent).toContain("Tambah ·");
    expect(document.activeElement?.getAttribute("data-step-key")).toBe("Ayam/Paha/Matah");
  });

  it("closes one layer per Escape: a step goes back to the sheet, the sheet closes on the next", async () => {
    await render(groups);
    for (const name of ["A", "B", "C", "Ayam", "Paha", "Matah"]) await tap(input(name));
    await tap(host.querySelector('button[aria-label="Atur pilihan untuk Matah"]')!);
    expect(host.querySelector(".v2-step")).not.toBeNull();
    const escape = () => act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await escape();
    expect(host.querySelector(".v2-step")).toBeNull();
    expect(host.querySelector(".item-sheet--closing")).toBeNull();
    await escape();
    expect(host.querySelector(".item-sheet--closing")).not.toBeNull();
  });

  it("takes a rejected add to the step that holds the missing group", async () => {
    await render(groups);
    for (const name of ["A", "B", "C", "Ayam", "Paha", "Matah"]) await tap(input(name));
    await tap(addButton());
    expect(text(".v2-step__count")).toBe("Langkah 2 dari 3");
    expect(host.querySelector("#modifier-Ayam__Paha__Matah__Pedas")).not.toBeNull();
    expect(host.querySelector(".v2-group__message--error")?.textContent).toBe("Pilih 1");
  });

  it("opens a collapsed fold again when a message sits inside it", async () => {
    await render(groups);
    for (const name of ["A", "B", "C", "Ayam"]) await tap(input(name));
    const toggle = () => host.querySelector<HTMLButtonElement>(".v2-children__toggle")!;
    await tap(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    await tap(addButton());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".v2-group__message--error")).not.toBeNull();
  });

  it("lets the guest close a fold that holds a message, and shows the message under its toggle", async () => {
    await render(groups);
    for (const name of ["A", "B", "C", "Ayam", "Paha"]) await tap(input(name));
    await tap(addButton());
    const toggle = () => host.querySelector<HTMLButtonElement>(".v2-children__toggle")!;
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    await tap(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    const message = toggle().parentElement!.querySelector(":scope > .v2-group__message--error");
    expect(message?.getAttribute("role")).toBe("alert");
    expect(message?.textContent).toBe("Pilih 1");
    await tap(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().parentElement!.querySelector(":scope > .v2-group__message--error")).toBeNull();
  });

  it("keeps the messages of groups outside a step when that step says what is missing", async () => {
    await render(groups);
    for (const name of ["A", "B", "Ayam", "Paha", "Matah"]) await tap(input(name));
    await tap(addButton());
    expect(host.querySelector("#modifier-Topping .v2-group__message--error")).not.toBeNull();
    await tap(host.querySelector('button[aria-label="Atur pilihan untuk Matah"]')!);
    await tap(host.querySelector(".item-sheet__footer--step .primary-button")!);
    expect(host.querySelector(".v2-step .v2-group__message--error")).not.toBeNull();
    await tap(host.querySelector(".v2-step__back")!);
    expect(host.querySelector("#modifier-Topping .v2-group__message--error")).not.toBeNull();
  });

  it("names each group with a legend that is the fieldset's own child", async () => {
    await render(groups);
    const fieldsets = [...host.querySelectorAll("fieldset")];
    expect(fieldsets.length).toBeGreaterThan(0);
    for (const fieldset of fieldsets) {
      const legends = fieldset.querySelectorAll("legend");
      expect(legends.length).toBeGreaterThanOrEqual(1);
      expect(fieldset.firstElementChild?.tagName).toBe("LEGEND");
    }
    expect(host.querySelector("fieldset > legend")?.textContent).toBe("Topping");
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nostroFixtureMenu } from "@/lib/catalog/fixture";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { getTenantBySlug } from "@/lib/tenancy/config";
import type { CartLine, OrderEntry } from "@/types/ordering";

/*
 * The note a guest writes on a dish (#367): 140 characters with a counter in the dish sheet and in the
 * cart, the same number the server checks, and no field at all when the store turned notes off.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/components/ordering/OrderProvider", () => ({ useOrder: () => order.value }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => undefined, back: () => undefined }) }));
vi.mock("@/lib/telemetry/browser", () => ({ track: () => undefined }));

const { ItemSheet } = await import("@/components/ordering/ItemSheet");
const { OrderItemsPage: CartExperience } = await import("./order-items-page");

const tenant = getTenantBySlug("nostro-cafe")!;
const menu = nostroFixtureMenu;
const dish = menu.menuItems.find((item) => item.available && item.modifierGroups.length === 0)!;
const line: CartLine = {
  id: "line-1",
  tenantId: tenant.id,
  menuSnapshotId: menu.id,
  menuItemId: dish.id,
  menuItemName: dish.name,
  basePriceRupiah: dish.priceRupiah,
  quantity: 1,
  selectedModifierOptions: [],
  note: "Tidak pedas",
};

function context(entry: Partial<OrderEntry>, lines: CartLine[] = []) {
  return {
    tenant,
    menu,
    cart: { tenantId: tenant.id, serviceMode: "TAKEAWAY", lines },
    copy: getOrderingCopy("id"),
    locale: "id",
    setLocale: () => undefined,
    entry: { storeId: "s", storeCode: "TBT", table: null, ...entry },
    orderingBlock: null,
    storeMessage: null,
    addCartLine: vi.fn(),
    showToast: vi.fn(),
    updateLineQuantity: vi.fn(),
    updateLineNote: vi.fn(),
    setServiceMode: () => undefined,
    quickAdd: () => undefined,
    quickRemove: () => undefined,
  };
}

/** Types into a React-controlled field the way a browser does. */
function type(field: HTMLTextAreaElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function button(host: HTMLElement, name: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name);
}

describe("the item note on the guest page", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const show = (element: ReturnType<typeof createElement>) => act(() => root!.render(element));

  it("caps the dish sheet's note at 140 characters and counts them", () => {
    order.value = context({});
    show(createElement(ItemSheet, { menu, item: dish, onClose: () => undefined }));
    const field = host.querySelector<HTMLTextAreaElement>("#item-note")!;
    expect(field.maxLength).toBe(140);
    expect(host.querySelector(".note-field")!.textContent).toContain("0/140");
    type(field, "Saus dipisah");
    expect(host.querySelector(".note-field")!.textContent).toContain("12/140");
    // The counter is read with the field, so a screen reader hears the limit.
    expect(document.getElementById(field.getAttribute("aria-describedby")!)!.textContent).toBe("12/140");
  });

  it("shows no note field in the dish sheet when the store turned notes off", () => {
    order.value = context({ itemNotes: false });
    show(createElement(ItemSheet, { menu, item: dish, onClose: () => undefined }));
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).not.toContain("Catatan untuk dapur");
  });

  it("lets the guest change a line's note from the cart, with the same limit and counter", () => {
    const ctx = context({}, [line]);
    order.value = ctx;
    show(createElement(CartExperience));
    expect(host.textContent).toContain("Tidak pedas");
    act(() => button(host, `Ubah catatan untuk ${dish.name}`)!.click());
    const field = host.querySelector<HTMLTextAreaElement>(".cart-line textarea")!;
    expect(field.value).toBe("Tidak pedas");
    expect(field.maxLength).toBe(140);
    expect(host.querySelector(".cart-line .note-field")!.textContent).toContain("11/140");
    type(field, "Es sedikit");
    act(() => button(host, "Simpan catatan")!.click());
    expect(ctx.updateLineNote).toHaveBeenCalledWith("line-1", "Es sedikit");
    expect(host.querySelector(".cart-line textarea")).toBeNull();
  });

  it("saves the note when focus leaves the editor, and leaves focus where the guest put it", () => {
    const other: CartLine = { ...line, id: "line-2", note: "" };
    const ctx = context({}, [line, other]);
    order.value = ctx;
    show(createElement(CartExperience));
    act(() => host.querySelector<HTMLButtonElement>("#note-edit-line-1")!.click());
    type(host.querySelector<HTMLTextAreaElement>(".cart-line textarea")!, "Es sedikit");
    const next = host.querySelector<HTMLButtonElement>("#note-edit-line-2")!;
    act(() => next.focus());
    expect(ctx.updateLineNote).toHaveBeenCalledTimes(1);
    expect(ctx.updateLineNote).toHaveBeenCalledWith("line-1", "Es sedikit");
    expect(host.querySelector(".cart-line textarea")).toBeNull();
    expect(document.activeElement).toBe(next);
  });

  it("does not save when focus moves to Batal, and Escape discards and returns focus", async () => {
    const ctx = context({}, [line]);
    order.value = ctx;
    show(createElement(CartExperience));
    act(() => host.querySelector<HTMLButtonElement>("#note-edit-line-1")!.click());
    const field = host.querySelector<HTMLTextAreaElement>(".cart-line textarea")!;
    type(field, "Es sedikit");
    act(() => button(host, "Batal")!.focus());
    expect(ctx.updateLineNote).not.toHaveBeenCalled();
    expect(host.querySelector(".cart-line textarea")).not.toBeNull();
    act(() => field.focus());
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    });
    expect(ctx.updateLineNote).not.toHaveBeenCalled();
    expect(host.querySelector(".cart-line textarea")).toBeNull();
    expect(document.activeElement?.id).toBe("note-edit-line-1");
  });

  it("keeps focus on the cart when saving a note merges the line into its twin (#500 review)", async () => {
    const twin: CartLine = { ...line, id: "line-2", note: "Es sedikit", quantity: 2 };
    const ctx = context({}, [line, twin]);
    // As setLineNote does: the edited line goes, and its twin takes its quantity.
    ctx.updateLineNote.mockImplementation(() => {
      order.value = { ...ctx, cart: { ...ctx.cart, lines: [{ ...twin, quantity: 3 }] } };
      show(createElement(CartExperience));
    });
    order.value = ctx;
    show(createElement(CartExperience));
    act(() => host.querySelector<HTMLButtonElement>("#note-edit-line-1")!.click());
    type(host.querySelector<HTMLTextAreaElement>(".cart-line textarea")!, "Es sedikit");
    act(() => button(host, "Simpan catatan")!.click());
    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    });
    expect(host.querySelectorAll(".cart-line")).toHaveLength(1);
    expect(document.activeElement?.id).toBe("note-edit-line-2");
  });

  it("adds a note from the cart to a line that has none, and cancelling changes nothing", () => {
    const ctx = context({}, [{ ...line, note: "" }]);
    order.value = ctx;
    show(createElement(CartExperience));
    act(() => button(host, `Tambah catatan untuk ${dish.name}`)!.click());
    expect(host.querySelector<HTMLTextAreaElement>(".cart-line textarea")!.value).toBe("");
    act(() => button(host, "Batal")!.click());
    expect(ctx.updateLineNote).not.toHaveBeenCalled();
    expect(host.querySelector(".cart-line textarea")).toBeNull();
  });

  it("offers no note editing in the cart when the store turned notes off", () => {
    order.value = context({ itemNotes: false }, [{ ...line, note: "" }]);
    show(createElement(CartExperience));
    expect(button(host, `Tambah catatan untuk ${dish.name}`)).toBeUndefined();
    expect(button(host, `Ubah catatan untuk ${dish.name}`)).toBeUndefined();
  });

  it("lets the guest remove a note already in the cart when the store turned notes off, but not change it (#428)", () => {
    const ctx = context({ itemNotes: false }, [line]);
    order.value = ctx;
    show(createElement(CartExperience));
    expect(host.textContent).toContain("Tidak pedas");
    expect(button(host, `Ubah catatan untuk ${dish.name}`)).toBeUndefined();
    const remove = button(host, `Hapus catatan untuk ${dish.name}`)!;
    expect(remove.textContent).toContain("Hapus catatan");
    act(() => remove.click());
    expect(ctx.updateLineNote).toHaveBeenCalledWith("line-1", "");
  });

  it("keeps focus on the cart when removing the note merges the line into its twin (#434 review)", async () => {
    const plain: CartLine = { ...line, id: "line-2", note: "", quantity: 2 };
    const ctx = context({ itemNotes: false }, [line, plain]);
    // As setLineNote does: the noted line goes, and its twin takes its quantity.
    ctx.updateLineNote.mockImplementation(() => {
      order.value = { ...ctx, cart: { ...ctx.cart, lines: [{ ...plain, quantity: 3 }] } };
      show(createElement(CartExperience));
    });
    order.value = ctx;
    show(createElement(CartExperience));
    const remove = button(host, `Hapus catatan untuk ${dish.name}`)!;
    remove.focus();
    act(() => remove.click());
    await act(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    });
    const lines = host.querySelectorAll(".cart-line");
    expect(lines).toHaveLength(1);
    expect(document.activeElement).not.toBe(document.body);
    expect(lines[0].querySelector(".cart-line__actions")?.contains(document.activeElement)).toBe(true);
  });

  it("offers no remove button while notes are on, where the editor clears a note (#428)", () => {
    order.value = context({}, [line]);
    show(createElement(CartExperience));
    expect(button(host, `Hapus catatan untuk ${dish.name}`)).toBeUndefined();
  });
});

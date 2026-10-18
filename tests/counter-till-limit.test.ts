// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DishSheet } from "@/components/counter/DishSheet";
import { dishRoom, indexMenu, qtyLimitMessage, type CartLine } from "@/lib/counter/cart";
import type { Snapshot, SnapshotDish } from "@/lib/counter/types";

/*
 * The till's side of the store's maximum per dish (#272): the snapshot carries it, the cart counts every
 * line of a dish together the way the server does, and the dish sheet stops its + at what is left.
 * The server's refusal is tested in tests/counter-api.test.ts.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dish = (id: string, extra: Partial<SnapshotDish> = {}): SnapshotDish => ({
  id,
  name: id,
  kind: "item",
  sku: null,
  taxCategoryId: null,
  imageUrl: null,
  trackStock: false,
  qtyOnHand: null,
  soldOut: false,
  price: { takeaway: 20000 },
  available: { takeaway: true },
  groups: [],
  openPrice: null,
  buttonColor: null,
  ...extra,
});
const snapshot = (maxQtyPerItem?: number) =>
  ({ menu: { categories: [], dishes: [dish("Nasi"), dish("Teh")], ...(maxQtyPerItem === undefined ? {} : { maxQtyPerItem }) } }) as unknown as Snapshot;
const line = (key: string, dishId: string, qty: number, note = ""): CartLine => ({ key, dishId, qty, note, picks: [] });

describe("the till's room for one dish", () => {
  const index = indexMenu(snapshot(5));
  const lines = [line("a", "Nasi", 2), line("b", "Nasi", 1, "pedas"), line("c", "Teh", 4)];

  it("counts every line of the dish, and leaves out the line being edited", () => {
    expect(index.maxQtyPerItem).toBe(5);
    expect(dishRoom(index, lines, "Nasi")).toBe(2);
    expect(dishRoom(index, lines, "Nasi", "a")).toBe(4);
    expect(dishRoom(index, lines, "Teh")).toBe(1);
    expect(dishRoom(index, [...lines, line("d", "Nasi", 4)], "Nasi")).toBe(0);
  });

  it("has no maximum when the snapshot was saved before it carried one", () => {
    expect(indexMenu(snapshot()).maxQtyPerItem).toBeNull();
    expect(dishRoom(indexMenu(snapshot()), lines, "Nasi")).toBe(Number.POSITIVE_INFINITY);
  });

  it("says the server's words", () => {
    expect(qtyLimitMessage(5, "Nasi")).toBe("Maksimal 5 Nasi per pesanan, sesuai pengaturan toko.");
  });
});

describe("the dish sheet at the maximum", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  function open(maxQty: number, qty = 1) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const saved: number[] = [];
    act(() =>
      root!.render(
        createElement(DishSheet, {
          index: indexMenu(snapshot(5)),
          channel: "takeaway",
          initial: { dishId: "Nasi", qty, note: "", picks: [] },
          editing: qty > 1,
          maxQty,
          onClose: () => {},
          onSave: (draft) => saved.push(draft.qty),
        }),
      ),
    );
    const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    return { plus: () => button("Tambah jumlah"), saved, qty: () => document.querySelector(".c-stepper output")!.textContent };
  }

  it("stops + at what the order can still take, and says why", () => {
    const sheet = open(2);
    expect(sheet.plus().disabled).toBe(false);
    expect(document.getElementById("dish-qty-limit")).toBeNull();
    act(() => sheet.plus().click());
    expect(sheet.qty()).toBe("2");
    expect(sheet.plus().disabled).toBe(true);
    expect(document.getElementById("dish-qty-limit")?.textContent).toBe("Maksimal 5 Nasi per pesanan, sesuai pengaturan toko.");
    act(() => document.querySelector<HTMLButtonElement>(".c-btn-primary")!.click());
    expect(sheet.saved).toEqual([2]);
  });

  it("will not save a line that is already over, after the store lowered its maximum", () => {
    const sheet = open(3, 4);
    act(() => document.querySelector<HTMLButtonElement>(".c-btn-primary")!.click());
    expect(sheet.saved).toEqual([]);
    expect(document.getElementById("dish-qty-limit")?.textContent).toBe("Maksimal 5 Nasi per pesanan, sesuai pengaturan toko. Kurangi jumlahnya.");
  });
});

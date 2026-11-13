// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CustomerDisplay } from "@/components/counter/CustomerDisplay";
import { indexMenu, type CartLine } from "@/lib/counter/cart";
import {
  buildCartState,
  listenForDisplayState,
  parseDisplayState,
  readDisplayEnabled,
  startDisplaySender,
  thanksState,
  writeDisplayEnabled,
} from "@/lib/counter/customer-display";
import type { Snapshot } from "@/lib/counter/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dish = (id: string, name: string, price: number, groups: unknown[] = []) => ({
  id, name, sku: null, imageUrl: null, soldOut: false, openPrice: null, buttonColor: null, taxCategoryId: null, groups,
  price: { takeaway: price }, available: { takeaway: true },
});
const snapshot = {
  menu: {
    categories: [],
    maxQtyPerItem: null,
    dishes: [
      dish("d1", "Kopi Susu", 20000, [{ id: "g1", name: "Susu", minSelect: 0, maxSelect: 1, options: [{ id: "o1", dishId: "d2", name: "Oat", isDefault: false, priceDelta: { takeaway: 5000 } }] }]),
      dish("d2", "Oat", 0),
    ],
  },
  pricing: { takeaway: { rules: [], rounding: "none" } },
  brand: { name: "Nostro", palette: { primary: "#b44e2b", onPrimary: "#ffffff" } },
} as unknown as Snapshot;
const index = indexMenu(snapshot);
const lines: CartLine[] = [{ key: "l1", dishId: "d1", qty: 2, note: "tanpa gula, untuk Rina 0812", picks: [{ optionId: "o1", qty: 1, picks: [] }] }];

describe("buildCartState", () => {
  it("is idle for an empty cart", () => {
    expect(buildCartState(snapshot, index, [], "takeaway", null).phase).toBe("idle");
  });

  it("prices lines in integer rupiah and never carries the cashier's note", () => {
    const state = buildCartState(snapshot, index, lines, "takeaway", null);
    expect(state).toMatchObject({ phase: "cart", grandTotal: 50000, lines: [{ name: "Kopi Susu", qty: 2, options: "Oat", total: 50000 }] });
    expect(JSON.stringify(state)).not.toMatch(/Rina|0812|tanpa gula/);
  });

  it("shows the discount without its reason", () => {
    const state = buildCartState(snapshot, index, lines, "takeaway", { kind: "amount", value: "5000", reason: "teman pemilik" });
    expect(state).toMatchObject({ grandTotal: 45000, rows: [{ label: "Subtotal", amount: 50000 }, { label: "Diskon", amount: -5000 }] });
    expect(JSON.stringify(state)).not.toContain("teman pemilik");
  });
});

describe("parseDisplayState", () => {
  it("round-trips what the cashier builds", () => {
    const built = buildCartState(snapshot, index, lines, "takeaway", null);
    expect(parseDisplayState(JSON.parse(JSON.stringify(built)))).toEqual(built);
    const thanks = thanksState(snapshot, 50000);
    expect(parseDisplayState(JSON.parse(JSON.stringify(thanks)))).toEqual(thanks);
  });

  it.each([
    ["not an object", "x"],
    ["unknown phase", { phase: "qris", grandTotal: 1 }],
    ["fractional total", { phase: "thanks", grandTotal: 1.5 }],
    ["line without a quantity", { phase: "cart", grandTotal: 1, rows: [], lines: [{ name: "a", total: 1 }] }],
  ])("drops %s", (_name, raw) => {
    expect(parseDisplayState(raw)).toBeNull();
  });

  it("keeps only plain colours and https logos from the brand", () => {
    const state = parseDisplayState({ phase: "idle", brand: { name: "X", markUrl: "javascript:alert(1)", colors: { primary: "red; background:url(x)" } } });
    expect(state?.brand.markUrl).toBeNull();
    expect(state?.brand.colors.primary).toBeNull();
  });
});

describe("setting", () => {
  it("is off until switched on, and on again after a restart", () => {
    window.localStorage.clear();
    expect(readDisplayEnabled()).toBe(false);
    writeDisplayEnabled(true);
    expect(readDisplayEnabled()).toBe(true);
    writeDisplayEnabled(false);
    expect(readDisplayEnabled()).toBe(false);
  });
});

describe("transport", () => {
  it("a display opened after the last state still gets it", async () => {
    const sender = startDisplaySender();
    sender.send(thanksState(snapshot, 1234));
    const got: unknown[] = [];
    const stop = listenForDisplayState((s) => got.push(s));
    await new Promise((r) => setTimeout(r, 30));
    stop();
    sender.stop();
    expect(got).toMatchObject([{ phase: "thanks", grandTotal: 1234 }]);
  });

  it("the shell can push JSON, and a malformed push keeps the last state", () => {
    const got: unknown[] = [];
    const stop = listenForDisplayState((s) => got.push(s));
    const host = window as unknown as { ServanaCustomerDisplay: { update(json: string): void } };
    host.ServanaCustomerDisplay.update(JSON.stringify(thanksState(snapshot, 9000)));
    host.ServanaCustomerDisplay.update("{not json");
    stop();
    expect(got).toHaveLength(1);
    expect((window as unknown as { ServanaCustomerDisplay?: unknown }).ServanaCustomerDisplay).toBeUndefined();
  });
});

describe("CustomerDisplay page", () => {
  let host: HTMLDivElement | null = null;
  afterEach(() => host?.remove());

  it("welcomes, then shows the cart and total, then thanks", async () => {
    host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(CustomerDisplay)));
    expect(host.textContent).toContain("Selamat datang");

    const sender = startDisplaySender();
    await act(async () => {
      sender.send(buildCartState(snapshot, index, lines, "takeaway", null));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(host.textContent).toContain("Kopi Susu");
    expect(host.textContent).toContain("Rp 50.000");
    expect(host.textContent).not.toContain("Rina");

    await act(async () => {
      sender.send(thanksState(snapshot, 50000));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(host.textContent).toContain("Terima kasih");
    sender.stop();
    act(() => root.unmount());
  });
});

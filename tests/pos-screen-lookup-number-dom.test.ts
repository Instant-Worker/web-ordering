// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexMenu } from "@/lib/counter/cart";

/*
 * Hermes 5606931757 on #610 (major): the number "Cari" looked up on a cart must reach the order on every
 * way a cart becomes one, not only "Bayar". It lives in the cart's own field, so closing the sheet, saving
 * for later, sending to a table or reopening the sheet all carry it, and typing it back out gives the
 * cart its own number again.
 */

// Radix Select (the table list) calls these; happy-dom has none.
Element.prototype.scrollIntoView ||= () => {};
Element.prototype.hasPointerCapture ||= () => false;
Element.prototype.releasePointerCapture ||= () => {};

const LOOKED_UP = "+6281234567890";
const OWN = "+6281300001111";
const posted: Record<string, unknown>[] = [];
const snapshot = {
  cashier: { permissions: [] as string[] },
  device: { id: "dev1", code: "K1", name: "Kasir 1" },
  channels: ["takeaway", "dine_in"],
  tables: [{ id: "t1", code: "M1", area: null, capacity: 4, session: null }],
  store: { id: "s1", code: "TBT", name: "Uji", timezone: "Asia/Jakarta", merchant: { id: "m1", name: "Uji", slug: "uji" } },
  menu: {
    categories: [{ id: "c1", name: "Kopi", dishIds: ["d1"] }],
    dishes: [
      {
        id: "d1",
        name: "Kopi",
        kind: "dish",
        sku: null,
        taxCategoryId: null,
        imageUrl: null,
        trackStock: false,
        qtyOnHand: null,
        soldOut: false,
        price: { takeaway: 20_000, dine_in: 20_000 },
        available: { takeaway: true, dine_in: true },
        groups: [],
      },
    ],
  },
  pricing: {},
  paymentMethods: [{ code: "cash", name: "Tunai", type: "cash", needsReference: false }],
  edcTerminals: [],
  counterQris: { available: false },
  memberLookup: { available: true, codeAvailable: true, mode: "points" },
  whatsappReceipt: { available: true },
  printStations: { stations: [], heldStationIds: [] },
};
const counter = {
  snapshot,
  menu: indexMenu(snapshot as never),
  client: {
    newId: () => crypto.randomUUID(),
    get: vi.fn(async (path: string) => {
      if (path.startsWith("customers/lookup")) return { state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: null, mode: "points" };
      throw new Error(`no GET ${path}`);
    }),
    send: vi.fn(async (method: string, path: string, body: Record<string, unknown>) => {
      if (path === "orders") {
        posted.push(body);
        return { order: { id: body.id, orderNo: `A00${posted.length}`, outstanding: 20_000 } };
      }
      if (path === "table-sessions") return {};
      throw new Error(`no ${method} ${path}`);
    }),
  },
  notify: vi.fn(),
  refresh: vi.fn(async () => undefined),
  syncPrints: vi.fn(async () => undefined),
  setOnline: vi.fn(),
  attempt: vi.fn(),
  online: true,
};
vi.mock("@/components/counter/CounterProvider", () => ({ useCounter: () => counter }));
const { PosScreen } = await import("@/components/counter/PosScreen");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  // The cart is kept per device across reloads (#1395); every case starts from an empty one.
  window.sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  posted.length = 0;
  act(() => root!.render(createElement(PosScreen)));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const button = (text: string | RegExp) => {
  const found = [...document.querySelectorAll("button")].find((b) =>
    typeof text === "string" ? b.textContent?.trim() === text || b.getAttribute("aria-label") === text : text.test(b.textContent ?? ""),
  );
  if (!found) throw new Error(`no button ${text} in: ${document.body.textContent}`);
  return found;
};
const tap = (text: string | RegExp) =>
  act(async () => {
    button(text).click();
  });
const setValue = (input: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(() => {
    const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
/** The table list is the shared Radix Select: open it from the keyboard, then pick the first real table. */
async function pickTable() {
  await act(async () => {
    const trigger = document.querySelector<HTMLElement>('.c-cart [role="combobox"]')!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await act(async () => {
    document.querySelectorAll<HTMLElement>('[role="option"]')[1].click();
  });
}
const panelField = () => document.querySelector<HTMLInputElement>(".c-member input[type=tel]")!;
const cartField = () => [...document.querySelectorAll<HTMLInputElement>(".c-cart input[type=tel]")][0];
const addKopi = () =>
  act(async () => {
    document.querySelector<HTMLButtonElement>('button[aria-label^="Kopi,"]')!.click();
  });
const closeSheet = () =>
  act(async () => {
    document.querySelector<HTMLButtonElement>('.c-sheet button[aria-label="Tutup"]')!.click();
  });
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

/** Kopi in the cart, Bayar, "Cari" a number in Pelanggan, then close the sheet. */
async function lookUpThenClose(number = "0812 3456 7890") {
  await addKopi();
  await tap(/^Bayar /);
  await settle();
  setValue(panelField(), number);
  await tap("Cari");
  expect(document.body.textContent).toContain("Poin pesanan ini masuk ke nomor ini.");
  await closeSheet();
}

describe("the looked-up number on every way a cart becomes an order (Hermes 5606931757)", () => {
  const paths: { row: string; finish: () => Promise<void> }[] = [
    { row: "P1 Cari, close the sheet, Simpan bayar nanti", finish: () => tap("Simpan, bayar nanti") },
    {
      row: "P2 Cari, close the sheet, Bayar again and pay",
      finish: async () => {
        await tap(/^Bayar /);
        await settle();
        // The reopened panel starts from the cart's number, which is the looked-up one now.
        expect(panelField().value).toBe("0812-3456-7890");
        await tap(/^Terima /);
        await settle();
      },
    },
    {
      row: "P3 Cari, close the sheet, dine in at a table, Kirim ke meja",
      finish: async () => {
        await tap("Makan di sini");
        await pickTable();
        await tap(/^Kirim ke meja/);
      },
    },
  ];
  for (const { row, finish } of paths) {
    it(`${row}: the order carries the number`, async () => {
      await lookUpThenClose();
      // Visible in the cart while the sheet is closed: what the order will collect on.
      expect(cartField().value).toBe("0812-3456-7890");
      await finish();
      await settle();
      expect(posted.length).toBeGreaterThan(0);
      expect(posted.at(-1)!.customerPhone).toBe(LOOKED_UP);
    });
  }

  it("P4 the cashier types over the looked-up number: the cart's own number comes back and the order carries it", async () => {
    await act(async () => undefined);
    setValue(cartField(), "0813 0000 1111");
    await lookUpThenClose();
    await tap(/^Bayar /);
    await settle();
    setValue(panelField(), "0812 3");
    await closeSheet();
    expect(cartField().value).toBe("0813 0000 1111");
    await tap("Simpan, bayar nanti");
    await settle();
    expect(posted.at(-1)!.customerPhone).toBe(OWN);
  });

  it("P5 a saved cart starts the next one with no number", async () => {
    await lookUpThenClose();
    await tap("Simpan, bayar nanti");
    await settle();
    expect(cartField().value).toBe("");
    await addKopi();
    await tap("Simpan, bayar nanti");
    await settle();
    expect(posted.at(-1)!.customerPhone).toBeUndefined();
  });
});

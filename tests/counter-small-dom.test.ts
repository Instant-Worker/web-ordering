// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * QA Counter round 2, the small ones bundled in one PR:
 * - #404: the pay sheet's "Metode bayar" and EDC machine groups are `role="radio"` buttons, so they follow
 *   the WAI-ARIA radio group pattern: one Tab stop per group, arrow keys move the choice.
 * - #414: a decimal discount percent is written with a decimal comma ("33,333%"), never "33.333%",
 *   which an Indonesian reader takes for thirty-three thousand.
 * - #456: the pairing screen brings focus back to "Kode pasang" when the code is missing, and points to
 *   Studio's real menu (Cabang › the branch › tab Kasir; there is no "Toko").
 */

const counter = {
  pair: vi.fn(),
  snapshot: {
    paymentMethods: [
      { code: "cash", name: "Tunai", type: "cash", needsReference: false },
      { code: "credit", name: "Kartu kredit (EDC)", type: "card_present", needsReference: true },
      { code: "debit", name: "Kartu debit (EDC)", type: "card_present", needsReference: true },
    ],
    edcTerminals: [
      { id: "t1", bank: "BCA", name: "EDC 1" },
      { id: "t2", bank: "Mandiri", name: "EDC 2" },
    ],
    counterQris: { available: false },
    cashier: { permissions: [] },
    store: { id: "s1", merchant: { slug: "uji" } },
  },
  client: { send: vi.fn(), get: vi.fn() },
  notify: vi.fn(),
  syncPrints: vi.fn(),
  setOnline: vi.fn(),
  online: true,
};
vi.mock("@/components/counter/CounterProvider", () => ({ useCounter: () => counter }));
const { PaySheet } = await import("@/components/counter/PaySheet");
const { PairScreen } = await import("@/components/counter/Gates");
const { DiscountSheet } = await import("@/components/counter/PosScreen");
const { formatPercent } = await import("@/lib/counter/percent");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const radios = (label: string) => {
  const group = document.querySelector(`[role=radiogroup][aria-label="${label}"], [role=radiogroup][aria-labelledby="${label}"]`);
  expect(group, label).not.toBeNull();
  return [...group!.querySelectorAll<HTMLElement>("[role=radio]")];
};
const press = (el: Element, key: string) => act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
const checked = (list: HTMLElement[]) => list.findIndex((r) => r.getAttribute("aria-checked") === "true");

describe("the pay sheet's radio groups (#404)", () => {
  const open = () => act(() => root!.render(createElement(PaySheet, { title: "Bayar", due: 6_000, target: { kind: "order", id: "o1" } as never, onClose: () => undefined })));

  it("gives the payment methods one Tab stop, on the chosen method", () => {
    open();
    const list = radios("Metode bayar");
    expect(list.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it("moves the choice and the focus with the arrow keys, wrapping and skipping a disabled radio", () => {
    open();
    let list = radios("Metode bayar");
    list[0].focus();
    press(list[0], "ArrowRight");
    list = radios("Metode bayar");
    expect(checked(list)).toBe(1);
    expect(document.activeElement).toBe(list[1]);
    expect(list.map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1]);
    press(list[1], "ArrowDown");
    press(radios("Metode bayar")[2], "ArrowDown");
    // QRIS is off at this store (disabled), so the next stop wraps to Tunai.
    list = radios("Metode bayar");
    expect(checked(list)).toBe(0);
    expect(document.activeElement).toBe(list[0]);
    press(list[0], "ArrowLeft");
    list = radios("Metode bayar");
    expect(checked(list)).toBe(2);
    press(list[2], "Home");
    expect(checked(radios("Metode bayar"))).toBe(0);
    press(radios("Metode bayar")[0], "End");
    expect(checked(radios("Metode bayar"))).toBe(2);
  });

  it("does the same in the EDC machine group, which starts with one Tab stop on the first machine when none is chosen", () => {
    open();
    press(radios("Metode bayar")[0], "ArrowRight");
    let list = radios("edc-terminal-label");
    expect(checked(list)).toBe(-1);
    expect(list.map((r) => r.tabIndex)).toEqual([0, -1]);
    list[0].focus();
    press(list[0], "ArrowRight");
    list = radios("edc-terminal-label");
    expect(checked(list)).toBe(1);
    expect(document.activeElement).toBe(list[1]);
  });
});

describe("a decimal discount percent (#414)", () => {
  it("is written with a decimal comma", () => {
    expect(formatPercent("33.333")).toBe("33,333");
    expect(formatPercent("12.5")).toBe("12,5");
    expect(formatPercent("10")).toBe("10");
    expect(formatPercent(100)).toBe("100");
  });

  it("shows the comma in the discount field as the cashier typed it", () => {
    act(() => root!.render(createElement(DiscountSheet, { initial: null, subtotal: 12_500, onClose: () => undefined, onSave: () => undefined })));
    const input = host.ownerDocument.querySelector<HTMLInputElement>("input[inputmode=decimal]")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "33,333");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.ownerDocument.querySelector<HTMLInputElement>("input[inputmode=decimal]")!.value).toBe("33,333");
    expect(host.ownerDocument.body.textContent).not.toContain("Isi 0,001 sampai 100.");
  });
});

describe("the pairing screen (#456)", () => {
  it("brings focus back to Kode pasang when the code is missing, with the message tied to it", async () => {
    act(() => root!.render(createElement(PairScreen)));
    const button = host.querySelector<HTMLButtonElement>("button[type=submit]")!;
    button.focus();
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    const input = host.querySelector("input")!;
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("pair-error");
    expect(counter.pair).not.toHaveBeenCalled();
  });

  it("tells the cashier to sign in to pair the device (KSR-11), without a Studio menu path", () => {
    act(() => root!.render(createElement(PairScreen)));
    const lead = host.querySelector(".c-gate-card > p")!.textContent;
    expect(lead).toBe("Perangkat ini belum dipasang. Masuk dengan akun manajer atau pemilik toko untuk memasangnya ke cabang.");
    expect(lead).not.toContain("Studio");
  });
});

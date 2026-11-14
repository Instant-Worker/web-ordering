// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
const { PaymentRows, RefundQueue } = await import("@/components/admin/PayHistory");

/* PAY-07 D2: the detail dialog with its refund form, and the manual refund queue (designer's board 13 Nov 2026). */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const paid = { id: "p1", when: "13 Nov 14.02", order: "A-214", method: "QRIS", amount: 84_000, paid: 84_000, chip: { label: "Berhasil", tone: "ok" as const }, cancelText: null, refunded: 0, refundable: 84_000, qris: true };
const noop = async () => ({});
const tap = (label: string) => act(async () => (document.querySelector<HTMLElement>(`[aria-label="${label}"]`) ?? [...document.querySelectorAll("button")].find((b) => b.textContent === label))!.click());

describe("payment detail", () => {
  it("opens with the facts, a refund form that warns QRIS goes through a manual transfer, and a red Ajukan refund", async () => {
    act(() => root.render(createElement(PaymentRows, { rows: [paid], canRefund: true, slug: "s", refund: noop })));
    await tap("Rincian pembayaran A-214");
    const dialog = document.querySelector("[role=dialog]")!;
    expect(dialog.querySelector("h2")?.textContent).toBe("Pembayaran A-214");
    expect(dialog.textContent).toContain("Rp84.000");
    expect(dialog.textContent).toContain("QRIS tidak bisa dikembalikan otomatis");
    expect(dialog.querySelector<HTMLInputElement>("input[name=amount]")!.value).toBe("84000");
    expect(dialog.querySelector(".admin-button-danger")?.textContent).toBe("Ajukan refund");
  });

  it("shows what the gateway took on an overpayment, and the refund cap follows it", async () => {
    act(() => root.render(createElement(PaymentRows, { rows: [{ ...paid, amount: 50_000, paid: 52_000, refundable: 52_000 }], canRefund: true, slug: "s", refund: noop })));
    await tap("Rincian pembayaran A-214");
    const dialog = document.querySelector("[role=dialog]")!;
    expect(dialog.textContent).toContain("Diterima gateway");
    expect(dialog.textContent).toContain("Paling banyak Rp52.000");
  });

  it("offers no refund form to staff without the permission, or when nothing is left to return", async () => {
    act(() => root.render(createElement(PaymentRows, { rows: [paid, { ...paid, id: "p2", order: "A-212", refundable: 0 }], canRefund: false, slug: "s", refund: noop })));
    await tap("Rincian pembayaran A-214");
    expect(document.querySelector("input[name=amount]")).toBeNull();
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("tidak punya izin mengajukan refund");
  });
});

describe("refund key", () => {
  it("keeps the typed minus for the server to refuse, and uses a new key after each saved refund", async () => {
    const keys: string[] = [];
    let saved = 0;
    const refund = async (_slug: string, _id: string, _state: unknown, form: FormData) => {
      keys.push(String(form.get("key")));
      return { saved: ++saved };
    };
    act(() => root.render(createElement(PaymentRows, { rows: [paid], canRefund: true, slug: "s", refund })));
    await tap("Rincian pembayaran A-214");
    const amount = document.querySelector<HTMLInputElement>("input[name=amount]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(amount, "-5000");
      amount.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(amount.value).toBe("-5000");
    const submit = () => act(async () => void document.querySelector<HTMLButtonElement>(".admin-button-danger")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    await submit();
    await submit();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });
});

describe("manual refund queue", () => {
  const rows = [
    { id: "r1", order: "A-209", amount: 31_000, paid: 31_000, when: "13 Nov 12.30", done: null },
    { id: "r2", order: "A-170", amount: 22_000, paid: 22_000, when: "12 Nov 18.05", done: { when: "13 Nov 10.15", by: "Rina", note: null } },
  ];

  it("has no destination column and no request-number button; done rows show when and who", () => {
    act(() => root.render(createElement(RefundQueue, { rows, canComplete: true, slug: "s", complete: noop })));
    const text = host.textContent ?? "";
    expect(text).not.toMatch(/Tujuan|Minta nomor/);
    expect(text).toContain("Perlu transfer");
    expect(text).toContain("13 Nov 10.15 oleh Rina");
    expect(host.querySelectorAll("button")).toHaveLength(1); // only the waiting row has an action
  });

  it("completes through a dialog with an optional note that warns against account numbers", async () => {
    act(() => root.render(createElement(RefundQueue, { rows, canComplete: true, slug: "s", complete: noop })));
    await tap("Tandai selesai refund A-209");
    const dialog = document.querySelector("[role=dialog]")!;
    expect(dialog.querySelector("h2")?.textContent).toBe("Tandai refund selesai");
    expect(dialog.textContent).toContain("Catatan transfer (opsional)");
    expect(dialog.textContent).toContain("Jangan tulis nomor rekening atau e-wallet");
    expect(dialog.querySelector<HTMLInputElement>("input[name=note]")!.required).toBe(false);
  });
});

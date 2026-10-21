// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberPanel, voucherValue, type MemberApi, type MemberView } from "@/components/counter/MemberPanel";
import { CounterApiError } from "@/lib/counter/api";
import { rupiah } from "@/components/counter/format";

/*
 * "Pelanggan" on Counter's pay sheet (#403). The server decides; the panel asks it in the right order,
 * counts few taps for the cashier, keeps one key per voucher until an answer arrives, and shows only
 * the masked answers it gets.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORDER = "11111111-1111-4111-8111-111111111111";
const EXPIRES = "2026-10-21T07:10:00.000Z";
const verified = (applied: { discountId: string; name: string; amount: number; removable?: boolean } | null = null): MemberView => ({
  verified: true,
  phone: "+62 812-****-7890",
  expiresAt: EXPIRES,
  member: {
    name: "Ran***",
    mode: "points",
    points: 500,
    tier: { name: "Gold", color: "#c90" },
    stampCard: null,
    vouchers: applied ? [] : [{ code: "KOPI10", name: "Potongan kopi", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 0, expiresAt: "2026-11-20T00:00:00.000Z" }],
    rewards: [{ programId: "22222222-2222-4222-8222-222222222222", name: "Tukar 100 poin", pointsCost: 100, affordable: true }],
  },
  applied: applied ? { removable: true, ...applied } : null,
});

/** A fake Counter server keyed by "METHOD path". */
function fakeApi(routes: Record<string, (body: unknown, key?: string) => unknown>) {
  const calls: { method: string; path: string; body: unknown; key?: string }[] = [];
  let n = 0;
  const answer = async (method: string, path: string, body?: unknown, key?: string) => {
    calls.push({ method, path, body, key });
    const route = Object.keys(routes).find((r) => `${method} ${path}`.startsWith(r));
    if (!route) throw new Error(`no route for ${method} ${path}`);
    const value = routes[route](body, key);
    if (value instanceof Error) throw value;
    return value;
  };
  const api: MemberApi = {
    get: <T,>(path: string) => answer("GET", path) as Promise<T>,
    send: <T,>(method: "POST" | "DELETE", path: string, body?: unknown, key?: string) => answer(method, path, body, key) as Promise<T>,
    newId: () => `key-${++n}`,
  };
  return { api, calls };
}

describe("Pelanggan on the pay sheet", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  let taps = 0;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    taps = 0;
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const render = (api: MemberApi, props: Partial<Parameters<typeof MemberPanel>[0]> = {}) => {
    const onOrder = vi.fn();
    const ensureOrder = vi.fn(async () => ORDER);
    act(() =>
      root!.render(
        createElement(MemberPanel, { api, online: true, codeAvailable: true, initialPhone: "0812 3456 7890", locked: false, ensureOrder, onOrder, ...props }),
      ),
    );
    return { onOrder, ensureOrder };
  };
  const button = (name: string | RegExp) => {
    const found = [...host.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent === name || b.getAttribute("aria-label") === name : name.test(b.getAttribute("aria-label") ?? b.textContent ?? "")));
    if (!found) throw new Error(`no button ${name} in: ${host.textContent}`);
    return found;
  };
  const tap = async (name: string | RegExp) => {
    taps++;
    await act(async () => {
      button(name).click();
    });
  };
  const type = (label: string, value: string) =>
    act(() => {
      const input = [...host.querySelectorAll("input")].find((i) => i.id && host.querySelector(`label[for="${i.id}"]`)?.textContent === label)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  /** Enter in a field: what a barcode scanner sends after the code. */
  const enter = async (label: string) =>
    act(async () => {
      const input = [...host.querySelectorAll("input")].find((i) => host.querySelector(`label[for="${i.id}"]`)?.textContent === label)!;
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

  it("uses a voucher with a WhatsApp code in 4 taps (5 or fewer, DoD), and the bill follows the server", async () => {
    const { api, calls } = fakeApi({
      "GET customers/lookup": () => ({ state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: { name: "Gold", color: "#c90" }, mode: "points" }),
      [`POST orders/${ORDER}/member/code`]: () => ({ state: "code_sent", phone: "+62 812-****-7890", expiresAt: EXPIRES }),
      [`POST orders/${ORDER}/member/verify`]: () => verified(),
      [`POST orders/${ORDER}/member-voucher`]: () => ({ outstanding: 30_000 }),
      [`GET orders/${ORDER}/member`]: () => verified({ discountId: "d-1", name: "Potongan kopi", amount: 10_000 }),
    });
    const { onOrder } = render(api);
    await tap("Cari");
    expect(host.textContent).toContain("Ran*** · Gold. Poin pesanan ini masuk ke nomor ini.");
    await tap("Kirim kode WA");
    expect(host.textContent).toContain("Kode dikirim ke WhatsApp +62 812-****-7890");
    type("Kode dari WhatsApp tamu", "123456");
    await tap("Cek kode");
    expect(host.textContent).toContain("500 poin");
    expect(host.textContent).toContain(`Potongan ${rupiah(10_000)}`);
    await tap("Pakai voucher Potongan kopi");
    expect(taps).toBeLessThanOrEqual(5);
    expect(onOrder).toHaveBeenCalledWith({ outstanding: 30_000 });
    expect(host.textContent).toContain(`Dipakai di pesanan ini · −${rupiah(10_000)}`);
    expect(calls.map((c) => `${c.method} ${c.path.split("?")[0]}`)).toEqual([
      "GET customers/lookup",
      `POST orders/${ORDER}/member/code`,
      `POST orders/${ORDER}/member/verify`,
      `POST orders/${ORDER}/member-voucher`,
      `GET orders/${ORDER}/member`,
    ]);
    expect(calls[2].body).toEqual({ phone: "0812 3456 7890", code: "123456" });
    expect(calls[3].body).toEqual({ code: "KOPI10" });
  });

  it("takes the member QR from a scanner (Enter) with no number typed: 2 taps to a voucher", async () => {
    const token = `svm_${"a".repeat(32)}`;
    const { api, calls } = fakeApi({
      [`POST orders/${ORDER}/member/verify`]: () => verified(),
      [`POST orders/${ORDER}/member-voucher`]: () => ({ outstanding: 30_000 }),
      [`GET orders/${ORDER}/member`]: () => verified({ discountId: "d-1", name: "Potongan kopi", amount: 10_000 }),
    });
    render(api, { initialPhone: null });
    await tap("Pindai QR member");
    type("QR member dari HP tamu", ` ${token}\n`);
    await enter("QR member dari HP tamu");
    await tap("Pakai voucher Potongan kopi");
    expect(taps).toBe(2);
    expect(calls[0].body).toEqual({ memberToken: token });
  });

  it("refuses a scan that is not a member QR without asking the server", async () => {
    const { api, calls } = fakeApi({});
    render(api, { initialPhone: null });
    await tap("Pindai QR member");
    type("QR member dari HP tamu", "https://example.com/menu");
    await enter("QR member dari HP tamu");
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Ini bukan QR member. Minta tamu membuka Poin saya.");
    expect(calls).toEqual([]);
  });

  it("says how many tries are left after a wrong code, and offers only the QR without WhatsApp", async () => {
    const { api } = fakeApi({
      "GET customers/lookup": () => ({ state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: null, mode: "points" }),
      [`POST orders/${ORDER}/member/code`]: () => ({ state: "code_sent", phone: "+62 812-****-7890", expiresAt: EXPIRES }),
      [`POST orders/${ORDER}/member/verify`]: () => new CounterApiError("unprocessable", "Kodenya belum cocok.", 422, { reason: "code_wrong", attemptsLeft: 4 }),
    });
    render(api);
    await tap("Cari");
    await tap("Kirim kode WA");
    type("Kode dari WhatsApp tamu", "000000");
    await tap("Cek kode");
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Kodenya belum cocok. Sisa 4 kali coba.");

    act(() => root!.unmount());
    root = createRoot(host);
    render(api, { codeAvailable: false });
    await tap("Cari");
    expect(() => button("Kirim kode WA")).toThrow();
    expect(button("Pindai QR member")).toBeTruthy();
  });

  it("keeps the same key for a voucher after a lost answer, and a new one after a refusal", async () => {
    let fail: Error | null = new CounterApiError("network", "", 0, undefined);
    const { api, calls } = fakeApi({
      [`POST orders/${ORDER}/member/verify`]: () => verified(),
      [`POST orders/${ORDER}/member-voucher`]: () => fail ?? { outstanding: 30_000 },
      [`GET orders/${ORDER}/member`]: () => verified(),
    });
    render(api, { initialPhone: null });
    await tap("Pindai QR member");
    type("QR member dari HP tamu", `svm_${"b".repeat(32)}`);
    await enter("QR member dari HP tamu");
    await tap("Pakai voucher Potongan kopi");
    expect(host.querySelector("[role=alert]")?.textContent).toContain("tidak akan terpakai dua kali");
    fail = new CounterApiError("unprocessable", "Voucher sudah dipakai.", 422, { reason: "used" });
    await tap("Pakai voucher Potongan kopi");
    fail = null;
    await tap("Pakai voucher Potongan kopi");
    const keys = calls.filter((c) => c.path.endsWith("member-voucher")).map((c) => c.key);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it("goes back to proving the number when the proof ran out", async () => {
    const { api } = fakeApi({
      [`POST orders/${ORDER}/member/verify`]: () => verified(),
      [`POST orders/${ORDER}/member-voucher`]: () => new CounterApiError("forbidden", "Verifikasi pelanggan dulu (kode WhatsApp atau QR member).", 403, { reason: "verification_required" }),
    });
    render(api, { initialPhone: null });
    await tap("Pindai QR member");
    type("QR member dari HP tamu", `svm_${"c".repeat(32)}`);
    await enter("QR member dari HP tamu");
    await tap("Pakai voucher Potongan kopi");
    expect(host.textContent).not.toContain("500 poin");
    expect(button("Pindai QR member")).toBeTruthy();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Verifikasi pelanggan dulu");
  });

  it("removes the voucher on the order and offers one voucher per order", async () => {
    const { api, calls } = fakeApi({
      [`POST orders/${ORDER}/member/verify`]: () => verified({ discountId: "d-9", name: "Potongan kopi", amount: 10_000 }),
      [`DELETE orders/${ORDER}/discounts/d-9`]: () => ({ outstanding: 40_000 }),
      [`GET orders/${ORDER}/member`]: () => verified(),
    });
    const { onOrder } = render(api, { initialPhone: null });
    await tap("Pindai QR member");
    type("QR member dari HP tamu", `svm_${"d".repeat(32)}`);
    await enter("QR member dari HP tamu");
    expect(host.textContent).toContain("Satu voucher per pesanan.");
    expect(button("Tukar 100 poin untuk Tukar 100 poin").disabled).toBe(true);
    await tap("Hapus voucher Potongan kopi");
    expect(calls.at(-2)).toMatchObject({ method: "DELETE", path: `orders/${ORDER}/discounts/d-9` });
    expect(onOrder).toHaveBeenCalledWith({ outstanding: 40_000 });
    expect(button("Pakai voucher Potongan kopi").disabled).toBe(false);
  });

  it("offers no Hapus for a guest's own voucher from Servana Order", async () => {
    const { api } = fakeApi({ [`POST orders/${ORDER}/member/verify`]: () => verified({ discountId: "d-2", name: "Voucher tamu", amount: 5_000, removable: false }) });
    render(api, { initialPhone: null });
    await tap("Pindai QR member");
    type("QR member dari HP tamu", `svm_${"e".repeat(32)}`);
    await enter("QR member dari HP tamu");
    expect(host.textContent).toContain("Voucher tamu");
    expect(() => button("Hapus voucher Voucher tamu")).toThrow();
  });

  it("is read-only once a payment is taken, and offline", async () => {
    const { api } = fakeApi({});
    render(api, { locked: true });
    expect(button("Cari").disabled).toBe(true);
    expect(button("Pindai QR member").disabled).toBe(true);
    act(() => root!.unmount());
    root = createRoot(host);
    render(api, { online: false });
    expect(button("Cari").disabled).toBe(true);
    expect(host.textContent).toContain("Perlu internet untuk memakai poin dan voucher.");
  });

  it("names a voucher's value only from what Studio saved", () => {
    expect(voucherValue({ discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 0, name: "x" })).toBe(`Potongan ${rupiah(10_000)}`);
    expect(voucherValue({ discountType: "percent", value: 15, maxDiscount: 20_000, minSpend: 50_000, name: "x" })).toBe(`Diskon 15% · maks. ${rupiah(20_000)} · min. belanja ${rupiah(50_000)}`);
    expect(voucherValue({ discountType: "free_dish", value: 0, maxDiscount: null, minSpend: 0, name: "Gratis Croissant" })).toBe("Gratis Croissant");
  });
});

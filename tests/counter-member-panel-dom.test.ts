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

  /** A real tap: the focus follows the click, as on a tablet or with a mouse. */
  const press = async (name: string | RegExp) => {
    taps++;
    await act(async () => {
      const b = button(name);
      b.focus();
      b.click();
    });
  };
  /**
   * What a keyboard or a barcode scanner does (B1 on #607): every key goes to `document.activeElement`,
   * and Enter submits the form of a focused field (when its submit button is on) or clicks a focused
   * button. Nothing here picks the field, so a step that leaves the focus behind fails.
   */
  const keys = async (text: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const ch of text) {
      await act(async () => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return;
        if (ch === "\n") {
          if (!el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))) return;
          if (el instanceof HTMLInputElement && el.form) {
            const submit = el.form.querySelector<HTMLButtonElement>("button[type=submit]");
            if (submit && !submit.disabled) el.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
          } else if (el instanceof HTMLButtonElement && !el.disabled) el.click();
          return;
        }
        el.dispatchEvent(new KeyboardEvent("keydown", { key: ch, bubbles: true }));
        if (el instanceof HTMLInputElement && !el.disabled) {
          setter.call(el, el.value + ch);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
    }
  };
  const focused = () => {
    const el = document.activeElement as HTMLElement | null;
    const label = el?.id ? host.querySelector(`label[for="${el.id}"]`)?.textContent : null;
    return label ?? el?.getAttribute("aria-label") ?? el?.textContent ?? el?.tagName ?? null;
  };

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
      "GET customers/wa-code",
      `POST orders/${ORDER}/member/code`,
      `POST orders/${ORDER}/member/verify`,
      `POST orders/${ORDER}/member-voucher`,
      `GET orders/${ORDER}/member`,
    ]);
    expect(calls[3].body).toEqual({ phone: "0812 3456 7890", code: "123456" });
    expect(calls[4].body).toEqual({ code: "KOPI10" });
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
    const scrolled = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => undefined);
    await tap("Cek kode");
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Kodenya belum cocok. Sisa 4 kali coba.");
    // On a bill the panel is longer than the sheet's fold; the answer scrolls to where the cashier reads it (QA #654).
    expect(scrolled.mock.contexts).toContain(host.querySelector("[role=alert]"));
    scrolled.mockRestore();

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
    expect(host.textContent).toContain("Satu voucher per pesanan. Hapus dulu untuk ganti.");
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
    // No Hapus, so no "Hapus dulu" either (QA N1 on #607).
    expect(host.textContent).toContain("Satu voucher per pesanan.");
    expect(host.textContent).not.toContain("Hapus dulu");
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

  // ---- Focus at every step (B1, M1 on #607), driven only by real taps and keys.
  const token = `svm_${"f".repeat(32)}`;
  const memberRoutes = (extra: Record<string, (body: unknown, key?: string) => unknown> = {}) =>
    fakeApi({
      "GET customers/lookup": () => ({ state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: null, mode: "points" }),
      [`POST orders/${ORDER}/member/code`]: () => ({ state: "code_sent", phone: "+62 812-****-7890", expiresAt: EXPIRES }),
      [`POST orders/${ORDER}/member/verify`]: () => verified(),
      [`POST orders/${ORDER}/member-voucher`]: () => ({ outstanding: 30_000 }),
      [`GET orders/${ORDER}/member`]: () => verified({ discountId: "d-1", name: "Potongan kopi", amount: 10_000 }),
      [`DELETE orders/${ORDER}/discounts/d-1`]: () => ({ outstanding: 40_000 }),
      ...extra,
    });

  const focusRows: { row: string; run: () => Promise<void> }[] = [
    {
      row: "B1 a scanner after Pindai QR member types into the QR field and its Enter checks it: 2 taps to a voucher",
      run: async () => {
        const { api, calls } = memberRoutes();
        render(api, { initialPhone: null });
        await press("Pindai QR member");
        expect(focused()).toBe("QR member dari HP tamu");
        await keys(`${token}\n`);
        expect(calls.at(-1)).toMatchObject({ path: `orders/${ORDER}/member/verify`, body: { memberToken: token } });
        expect(focused()).toContain("Ran***");
        await press("Pakai voucher Potongan kopi");
        expect(taps).toBe(2);
        expect(focused()).toContain("Potongan kopi");
      },
    },
    {
      row: "B1 guard: a scan while the focus is still on the button reaches nothing, so the test above would catch the bug",
      run: async () => {
        const { api, calls } = memberRoutes();
        render(api, { initialPhone: null });
        await press("Pindai QR member");
        await act(async () => button("Pindai QR member").focus());
        await keys(`${token}\n`);
        expect(calls).toEqual([]);
      },
    },
    {
      row: "M1 every step of the code path hands the focus on: Cari → Kirim kode WA → the code field → the member → the voucher on the order",
      run: async () => {
        const { api, calls } = memberRoutes();
        render(api);
        await press("Cari");
        expect(focused()).toBe("Kirim kode WA");
        await keys("\n");
        expect(focused()).toBe("Kode dari WhatsApp tamu");
        await keys("123456\n");
        expect(calls.at(-1)).toMatchObject({ path: `orders/${ORDER}/member/verify`, body: { code: "123456" } });
        expect(focused()).toContain("Ran***");
        await press("Pakai voucher Potongan kopi");
        expect(focused()).toContain("Dipakai di pesanan ini");
        await press("Hapus voucher Potongan kopi");
        expect(focused()).toContain("Ran***");
      },
    },
    {
      row: "a new number puts the focus on Pindai QR member; a refusal gives the focus back to the button tapped",
      run: async () => {
        const { api } = memberRoutes({
          "GET customers/lookup": () => ({ state: "new", phone: "+62 812-****-7890" }),
          [`POST orders/${ORDER}/member/verify`]: () => new CounterApiError("unprocessable", "QR member sudah dipakai.", 422, { reason: "qr_invalid" }),
        });
        render(api);
        await press("Cari");
        expect(focused()).toBe("Pindai QR member");
        await keys("\n");
        expect(focused()).toBe("QR member dari HP tamu");
        await keys(`${token}\n`);
        expect(host.querySelector("[role=alert]")?.textContent).toBe("QR member sudah dipakai.");
        expect(focused()).toBe("QR member dari HP tamu");
      },
    },
  ];
  for (const { row, run } of focusRows) it(row, run);

  // ---- Wording and what the order can take (M2, M3, M5, M6 on #607).
  it("M2 words the panel in stempel for a stamp card, before and after the proof", async () => {
    const answers: Record<string, unknown> = {
      new: { state: "new", phone: "+62 812-****-7890" },
      member: { state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: null, mode: "stamps" },
    };
    for (const state of ["new", "member"]) {
      act(() => root!.unmount());
      root = createRoot(host);
      const { api } = fakeApi({
        "GET customers/lookup": () => answers[state],
        [`POST orders/${ORDER}/member/verify`]: () => ({ verified: true, phone: "+62 812-****-7890", member: null }),
      });
      render(api, { mode: "stamps", online: true });
      await press("Cari");
      expect(host.textContent).toContain(state === "new" ? "Belum ada stempel di nomor ini. Stempel pesanan ini masuk ke nomor ini." : "Ran***. Stempel pesanan ini masuk ke nomor ini.");
      if (state === "member") expect(host.textContent).toContain("Untuk melihat stempel dan memakai voucher");
      await press("Pindai QR member");
      await keys(`${token}\n`);
      expect(host.textContent).toContain("Belum ada stempel atau voucher; stempel pesanan ini masuk ke nomor ini.");
      expect(host.textContent).not.toMatch(/\bpoin\b/i);
    }
    act(() => root!.unmount());
    root = createRoot(host);
    render(fakeApi({}).api, { mode: "stamps", online: false });
    expect(host.textContent).toContain("Perlu internet untuk memakai stempel dan voucher.");
  });

  it("M3 paying an order from Pesanan opens on its number (masked) and the voucher already on it, with Hapus", async () => {
    const { api, calls } = fakeApi({
      [`GET orders/${ORDER}/member`]: () => ({ verified: false, phone: "+62 812-****-7890", applied: { discountId: "d-7", name: "Potongan kopi", amount: 10_000, removable: true } }),
      [`DELETE orders/${ORDER}/discounts/d-7`]: () => ({ outstanding: 40_000 }),
    });
    const { ensureOrder } = render(api, { initialPhone: null, orderId: ORDER });
    await act(async () => undefined);
    expect(host.textContent).toContain("Nomor di pesanan: +62 812-****-7890.");
    expect(host.textContent).toContain(`Dipakai di pesanan ini · −${rupiah(10_000)}`);
    await press("Hapus voucher Potongan kopi");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([`GET orders/${ORDER}/member`, `DELETE orders/${ORDER}/discounts/d-7`, `GET orders/${ORDER}/member`]);
    expect(ensureOrder).not.toHaveBeenCalled();
  });

  it("M5 turns Pakai and Tukar off for what the order cannot take, with the server's reason read with the button", async () => {
    const view = verified();
    if (view.verified && view.member) {
      view.member.vouchers = [{ ...view.member.vouchers[0], usable: false, why: "Minimal belanja Rp50.000 untuk voucher ini. Pesanan ini Rp40.000." }];
      view.member.rewards = [
        { programId: "r-1", name: "Gratis croissant", pointsCost: 100, affordable: true, usable: false, why: "Menu yang digratiskan hadiah ini belum ada di pesanan. Tambahkan menunya ke pesanan dulu." },
        { programId: "r-2", name: "Tukar 900", pointsCost: 900, affordable: false, usable: false, why: "Poin kurang: perlu 900 poin." },
      ];
    }
    const { api } = fakeApi({ [`POST orders/${ORDER}/member/verify`]: () => view });
    render(api, { initialPhone: null });
    await press("Pindai QR member");
    await keys(`${token}\n`);
    const pakai = button("Pakai voucher Potongan kopi");
    expect(pakai.disabled).toBe(true);
    expect(host.querySelector(`#${CSS.escape(pakai.getAttribute("aria-describedby")!)}`)?.textContent).toBe("Minimal belanja Rp50.000 untuk voucher ini. Pesanan ini Rp40.000.");
    const croissant = button("Tukar 100 poin untuk Gratis croissant");
    expect(croissant.disabled).toBe(true);
    expect(host.querySelector(`#${CSS.escape(croissant.getAttribute("aria-describedby")!)}`)?.textContent).toContain("Tambahkan menunya ke pesanan dulu.");
    // M6: the button reads "Poin kurang", and so does its accessible name (WCAG 2.5.3).
    const short = button(/^Poin kurang untuk Tukar 900/);
    expect(short.textContent).toBe("Poin kurang");
    expect(short.getAttribute("aria-label")).toBe("Poin kurang untuk Tukar 900: perlu 900 poin");
    expect(short.disabled).toBe(true);
  });
  // #608: "Poin pesanan ini masuk ke nomor ini" is true when it shows. "Cari" keeps the number on an
  // order that exists (a command, before the answer is drawn), or hands it to the sheet for the order
  // a cart becomes; never as a proof.
  const lookupMember = () => ({ state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: null, mode: "points" });
  const numberRows: {
    row: string;
    orderId: string | null;
    lookup: () => unknown;
    attach?: () => unknown;
    posted: string[];
    number: unknown[];
    promise: boolean;
    alert?: string;
  }[] = [
    {
      row: "N1 a known order: the number goes on it before the promise, and the receipt reads the order",
      orderId: ORDER,
      lookup: lookupMember,
      attach: () => ({ orderId: ORDER, phone: "+62 812-****-7890" }),
      posted: [`POST orders/${ORDER}/customer-phone`],
      number: [{ phone: null }],
      promise: true,
    },
    {
      row: "N2 a cart not yet an order: no order is made, the sheet gets the number for the order it makes",
      orderId: null,
      lookup: lookupMember,
      posted: [],
      number: [{ phone: "+6281234567890" }],
      promise: true,
    },
    {
      row: "N3 a new number on a known order: kept too, and promised",
      orderId: ORDER,
      lookup: () => ({ state: "new", phone: "+62 812-****-7890" }),
      attach: () => ({ orderId: ORDER, phone: "+62 812-****-7890" }),
      posted: [`POST orders/${ORDER}/customer-phone`],
      number: [{ phone: null }],
      promise: true,
    },
    {
      row: "N4 refused (another guest's voucher is on the order): the reason shows and nothing is promised",
      orderId: ORDER,
      lookup: lookupMember,
      attach: () => new CounterApiError("invalid_state", "Pesanan ini sudah memakai voucher pelanggan lain. Hapus voucher itu dulu.", 409, { reason: "one_voucher" }),
      posted: [`POST orders/${ORDER}/customer-phone`],
      number: [],
      promise: false,
      alert: "Pesanan ini sudah memakai voucher pelanggan lain. Hapus voucher itu dulu.",
    },
    {
      row: "N4b the answer to keeping it was lost: said as the number's, nothing promised",
      orderId: ORDER,
      lookup: lookupMember,
      attach: () => new CounterApiError("network", "", 0, undefined),
      posted: [`POST orders/${ORDER}/customer-phone`],
      number: [],
      promise: false,
      alert: "Koneksi terputus sebelum nomor tersimpan di pesanan. Tekan Cari lagi.",
    },
    {
      row: "N5 the programme is off: nothing kept, nothing promised",
      orderId: ORDER,
      lookup: () => ({ state: "off" }),
      posted: [],
      number: [],
      promise: false,
    },
  ];
  for (const r of numberRows) {
    it(r.row, async () => {
      const routes: Record<string, (body: unknown) => unknown> = { "GET customers/lookup": r.lookup, [`GET orders/${ORDER}/member`]: () => ({ verified: false, phone: null, applied: null }) };
      if (r.attach) routes[`POST orders/${ORDER}/customer-phone`] = r.attach;
      const { api, calls } = fakeApi(routes);
      const onNumber = vi.fn();
      const { ensureOrder } = render(api, { orderId: r.orderId, onNumber });
      await tap("Cari");
      const posts = calls.filter((c) => c.method === "POST");
      expect(posts.map((c) => `${c.method} ${c.path}`)).toEqual(r.posted);
      if (posts.length) expect(posts[0].body).toEqual({ phone: "+6281234567890" });
      expect(onNumber.mock.calls.map((c) => c[0])).toEqual(r.number);
      expect(ensureOrder).not.toHaveBeenCalled();
      expect(/masuk ke nomor ini/.test(host.textContent ?? "")).toBe(r.promise);
      if (r.alert) expect(host.querySelector("[role=alert]")?.textContent).toBe(r.alert);
    });
  }

  it("N5b a cart the sheet already made into an order (the total changed at the first try): the number goes on that order", async () => {
    const { api, calls } = fakeApi({ "GET customers/lookup": lookupMember, [`POST orders/${ORDER}/customer-phone`]: () => ({ orderId: ORDER, phone: "+62 812-****-7890" }) });
    const onNumber = vi.fn();
    render(api, { onNumber, orderNow: ORDER });
    await tap("Cari");
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([`orders/${ORDER}/customer-phone`]);
    expect(onNumber.mock.calls.map((c) => c[0])).toEqual([{ phone: null }]);
    // Once kept, the order's view is read again, so its number and any voucher on it stay drawn (QA m1 on #610).
    expect(calls.filter((c) => c.path === `orders/${ORDER}/member`).map((c) => c.method)).toEqual(["GET"]);
  });

  it("N6 a number typed after Cari on a cart takes the promise back, and the cart's own number counts again", async () => {
    const { api } = fakeApi({ "GET customers/lookup": lookupMember });
    const onNumber = vi.fn();
    render(api, { onNumber });
    await tap("Cari");
    type("No. HP pelanggan", "0813 0000 0000");
    expect(onNumber.mock.calls.map((c) => c[0])).toEqual([{ phone: "+6281234567890" }, null]);
    expect(host.textContent).not.toContain("masuk ke nomor ini");
  });

  // PM on #610 (R-CTR-3-26): the cashier reads the typed number back in full before "Cari" keeps it on
  // the order, at no extra tap; the guest's name stays masked as the server sends it (#607's noLeak).
  const readBackRows: { row: string; typed: string; shown: string | null }[] = [
    { row: "N8 a number typed as 0812 3456 7890 reads back in full", typed: "0812 3456 7890", shown: "Cocokkan dengan tamu: 0812-3456-7890" },
    { row: "N8b typed as +62 812-3456-7890 reads back the same way", typed: "+62 812-3456-7890", shown: "Cocokkan dengan tamu: 0812-3456-7890" },
    { row: "N8c a number not finished yet reads back nothing", typed: "0812 34", shown: null },
  ];
  for (const { row, typed, shown } of readBackRows) {
    it(row, async () => {
      const { api, calls } = fakeApi({ "GET customers/lookup": lookupMember, [`POST orders/${ORDER}/customer-phone`]: () => ({ orderId: ORDER, phone: "+62 812-****-7890" }) });
      render(api, { initialPhone: null, orderId: ORDER });
      type("No. HP pelanggan", typed);
      const field = host.querySelector<HTMLInputElement>("input[type=tel]")!;
      const note = field.getAttribute("aria-describedby") ? document.getElementById(field.getAttribute("aria-describedby")!) : null;
      // Before "Cari": no lookup and nothing kept, and the number shows in full, tied to the field.
      expect(calls.filter((c) => c.method === "POST" || c.path.startsWith("customers/"))).toEqual([]);
      expect(note?.textContent ?? null).toBe(shown);
      if (!shown) return;
      await tap("Cari");
      // The name is the server's masked one; the answer names the number now, so the read-back goes and
      // one number shows, not two (Hermes delta 2 on #610).
      expect(host.textContent).toContain("Ran***");
      expect(host.textContent).not.toContain(shown);
      expect(field.getAttribute("aria-describedby")).toBeNull();
      expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([`orders/${ORDER}/customer-phone`]);
    });
  }

  // QA M1 and m1 on #610 (PM defaults): a number on the order already is replaced only after one tap on
  // "Ganti nomor", never by a proven one, and a refusal keeps the order's number and voucher on screen.
  const ON_ORDER = "+62 813-****-1111";
  const refused = (reason: string, message: string, extra: Record<string, unknown> = {}) =>
    new CounterApiError("invalid_state", message, 409, { reason, ...extra });
  const heldRows: {
    row: string;
    answers: unknown[];
    applied?: { discountId: string; name: string; amount: number; removable: boolean };
    shows: string[];
    hides: string[];
    then?: "replace";
  }[] = [
    {
      row: "Q1 an unproven number on the order: Cari asks \"Ganti nomor di pesanan ini?\", one tap replaces it, then the promise shows",
      answers: [refused("replace_confirm", "Pesanan ini sudah memakai nomor.", { current: ON_ORDER }), { orderId: ORDER, phone: "+62 812-****-7890" }],
      shows: [`Ganti nomor di pesanan ini? Sekarang ${ON_ORDER}.`],
      hides: ["masuk ke nomor ini"],
      then: "replace",
    },
    {
      row: "Q2 a number the guest proved: no promise, the way to replace it (a proof), and the proof buttons",
      answers: [refused("proven_number", "Nomor di pesanan ini sudah dibuktikan tamu.", { current: ON_ORDER })],
      shows: ["Ran***. Nomor di pesanan ini sudah dibuktikan tamu, jadi belum diganti.", `Nomor di pesanan: ${ON_ORDER}`, "Kirim kode WA", "Pindai QR member"],
      hides: ["masuk ke nomor ini", "Ganti nomor"],
    },
    {
      row: "Q3 m1: the guest's own voucher: the refusal says why, and the order's number and voucher stay on screen",
      answers: [refused("one_voucher", "Pesanan ini memakai voucher tamu, jadi nomornya tidak bisa diganti.", { removable: false })],
      applied: { discountId: "d-1", name: "Voucher tamu", amount: 5_000, removable: false },
      shows: ["Pesanan ini memakai voucher tamu, jadi nomornya tidak bisa diganti.", `Nomor di pesanan: ${ON_ORDER}`, "Voucher tamu"],
      hides: ["masuk ke nomor ini", "Hapus voucher itu dulu", "Ganti nomor"],
    },
  ];
  for (const { row, answers, applied, shows, hides, then } of heldRows) {
    it(row, async () => {
      let n = 0;
      const { api, calls } = fakeApi({
        "GET customers/lookup": lookupMember,
        [`GET orders/${ORDER}/member`]: () => ({ verified: false, phone: ON_ORDER, applied: applied ?? null }),
        [`POST orders/${ORDER}/customer-phone`]: () => answers[Math.min(n++, answers.length - 1)],
      });
      render(api, { orderId: ORDER });
      await act(async () => new Promise((r) => setTimeout(r, 0)));
      await tap("Cari");
      for (const text of shows) expect(host.textContent).toContain(text);
      for (const text of hides) expect(host.textContent).not.toContain(text);
      const posts = () => calls.filter((c) => c.method === "POST");
      expect(posts().map((c) => c.body)).toEqual([{ phone: "+6281234567890" }]);
      if (then !== "replace") return;
      await tap("Ganti nomor");
      // One tap, a new command with the confirm, and only then the promise.
      expect(taps).toBe(2);
      expect(posts().map((c) => c.body)).toEqual([{ phone: "+6281234567890" }, { phone: "+6281234567890", replace: true }]);
      expect(new Set(posts().map((c) => c.key)).size).toBe(2);
      expect(host.textContent).toContain("Poin pesanan ini masuk ke nomor ini.");
      expect(host.textContent).not.toContain("Ganti nomor di pesanan ini?");
    });
  }

  it("Q4 an order with no number yet: Cari keeps it at once, with no question", async () => {
    const { api, calls } = fakeApi({
      "GET customers/lookup": lookupMember,
      [`GET orders/${ORDER}/member`]: () => ({ verified: false, phone: null, applied: null }),
      [`POST orders/${ORDER}/customer-phone`]: () => ({ orderId: ORDER, phone: "+62 812-****-7890" }),
    });
    render(api, { orderId: ORDER });
    await tap("Cari");
    expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([{ phone: "+6281234567890" }]);
    expect(host.textContent).toContain("Poin pesanan ini masuk ke nomor ini.");
    expect(host.textContent).not.toContain("Ganti nomor");
  });

  it("Q5 m2: a foreign or landline number reads back nothing and Counter does not take it", async () => {
    const { api } = fakeApi({ "GET customers/lookup": lookupMember });
    render(api, { initialPhone: null });
    for (const typed of ["+1 555 0100", "021 555 0100"]) {
      type("No. HP pelanggan", typed);
      expect(host.textContent).not.toContain("Cocokkan dengan tamu");
    }
  });

  it("N7 a proof makes the order's number the one the receipt reads", async () => {
    const { api } = fakeApi({ [`POST orders/${ORDER}/member/verify`]: () => verified() });
    const onNumber = vi.fn();
    render(api, { initialPhone: null, onNumber });
    await tap("Pindai QR member");
    type("QR member dari HP tamu", `svm_${"d".repeat(32)}`);
    await enter("QR member dari HP tamu");
    expect(onNumber.mock.calls.map((c) => c[0])).toEqual([{ phone: null }]);
  });

  // ---- A table bill (#611, ADR-081): the panel works on the bill and says what the bill earns on.
  const BILL = "33333333-3333-4333-8333-333333333333";
  const ROUND = "44444444-4444-4444-8444-444444444444";
  const billNote = { amount: 240_000, ownNumber: 1 };

  it("B-DOM1 on a table bill: Cari keeps the number on the bill, says what it earns on, and the voucher is the bill's", async () => {
    const { api, calls } = fakeApi({
      "GET customers/lookup": () => ({ state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: { name: "Gold", color: "#c90" }, mode: "points" }),
      [`POST table-sessions/${BILL}/customer-phone`]: () => ({ tableSessionId: BILL, phone: "+62 812-****-7890" }),
      [`POST table-sessions/${BILL}/member/code`]: () => ({ state: "code_sent", phone: "+62 812-****-7890", expiresAt: EXPIRES }),
      [`POST table-sessions/${BILL}/member/verify`]: () => ({ ...verified(), bill: billNote }),
      [`POST table-sessions/${BILL}/member-voucher`]: () => ({ outstanding: 216_000 }),
      [`GET table-sessions/${BILL}/member`]: () =>
        calls.some((c) => c.path.endsWith("member-voucher"))
          ? { ...verified({ discountId: "d-b", name: "Potongan kopi", amount: 24_000 }), applied: { discountId: "d-b", orderId: ROUND, name: "Potongan kopi", amount: 24_000, removable: true }, bill: billNote }
          : { verified: false, phone: calls.some((c) => c.path.endsWith("customer-phone")) ? "+62 812-****-7890" : null, applied: null, bill: billNote },
    });
    const { onOrder, ensureOrder } = render(api, { billId: BILL });
    await act(async () => undefined);
    await tap("Cari");
    expect(host.textContent).toContain(
      `Ran*** · Gold. Poin dari ${rupiah(240_000)} untuk semua pesanan di meja ini yang belum punya nomor. 1 pesanan sudah punya nomor sendiri; poinnya tetap ke nomor itu.`,
    );
    expect(host.textContent).not.toContain("Poin pesanan ini");
    await tap("Kirim kode WA");
    type("Kode dari WhatsApp tamu", "123456");
    await tap("Cek kode");
    expect(host.textContent).toContain(`Poin dari ${rupiah(240_000)}`);
    await tap("Pakai voucher Potongan kopi");
    expect(onOrder).toHaveBeenCalledWith({ outstanding: 216_000 });
    expect(host.textContent).toContain(`Dipakai di bill ini · −${rupiah(24_000)}`);
    expect(host.textContent).toContain("Satu voucher per bill. Hapus dulu untuk ganti.");
    expect(ensureOrder).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([
      `table-sessions/${BILL}/customer-phone`,
      `table-sessions/${BILL}/member/code`,
      `table-sessions/${BILL}/member/verify`,
      `table-sessions/${BILL}/member-voucher`,
    ]);
  });

  it("B-DOM3 stamp mode: a bill under the stamp minimum is told it earns no stamp yet, not promised one (QA #655)", async () => {
    const lookup = () => ({ state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: null, mode: "stamps" });
    for (const [amount, said, unsaid] of [
      [10_000, `Belum dapat stempel: bill ini ${rupiah(10_000)}, minimal ${rupiah(15_000)} untuk satu stempel.`, "satu stempel per bill"],
      [15_000, `Stempel dari ${rupiah(15_000)} untuk semua pesanan di meja ini yang belum punya nomor, satu stempel per bill.`, "Belum dapat stempel"],
    ] as const) {
      const note = { amount, ownNumber: 0, stampMinSpend: 15_000 };
      const { api } = fakeApi({
        "GET customers/lookup": lookup,
        [`POST table-sessions/${BILL}/customer-phone`]: () => ({ tableSessionId: BILL, phone: "+62 812-****-7890" }),
        [`GET table-sessions/${BILL}/member`]: () => ({ verified: false, phone: null, applied: null, bill: note }),
      });
      render(api, { billId: BILL, mode: "stamps" });
      await act(async () => undefined);
      await tap("Cari");
      expect(host.textContent).toContain(said);
      expect(host.textContent).not.toContain(unsaid);
      act(() => root!.unmount());
      root = createRoot(host);
    }
  });

  it("B-DOM2 Hapus on a bill takes the voucher off the round it sits on, and the amount due is the bill's", async () => {
    const applied = { discountId: "d-b", orderId: ROUND, name: "Potongan kopi", amount: 24_000, removable: true };
    const { api, calls } = fakeApi({
      [`GET table-sessions/${BILL}/member`]: () =>
        calls.some((c) => c.method === "DELETE") ? { ...verified(), bill: billNote } : { ...verified({ discountId: "d-b", name: "Potongan kopi", amount: 24_000 }), applied, bill: billNote },
      [`DELETE orders/${ROUND}/discounts/d-b`]: () => ({ outstanding: 64_000 }),
      [`GET table-sessions/${BILL}`]: () => ({ outstanding: 240_000 }),
    });
    const { onOrder } = render(api, { billId: BILL, initialPhone: null });
    await act(async () => undefined);
    await tap("Hapus voucher Potongan kopi");
    expect(calls.find((c) => c.method === "DELETE")?.path).toBe(`orders/${ROUND}/discounts/d-b`);
    expect(onOrder).toHaveBeenCalledWith({ outstanding: 240_000 });
  });

  it("clears the 'Tukar dipakai' note when the number changes, so it never sits on the next guest", async () => {
    const { api } = fakeApi({
      "GET customers/lookup": () => ({ state: "member", phone: "+62 812-****-7890", name: "Ran***", tier: null, mode: "points" }),
      "GET customers/wa-code": () => ({ state: "code", reward: "Gratis Kopi", pointsCost: 50, expiresAt: new Date(Date.now() + 600_000).toISOString(), expired: false, serverNow: new Date().toISOString() }),
      [`POST orders/${ORDER}/customer-phone`]: () => ({ orderId: ORDER, phone: "+62 812-****-7890" }),
      [`POST orders/${ORDER}/wa-code`]: () => ({ outstanding: 30_000, pointsSpent: 50 }),
      [`GET orders/${ORDER}/member`]: () => ({ verified: false, phone: null, applied: null }),
    });
    render(api, { orderId: ORDER });
    await tap("Cari");
    type("Kode tukar dari tamu (8 huruf atau angka)", "KOPI7Q2X");
    await tap("Pakai tukar ini");
    expect(host.textContent).toContain("Tukar dipakai.");
    type("No. HP pelanggan", "0812 3456 0000");
    expect(host.textContent).not.toContain("Tukar dipakai.");
  });
});

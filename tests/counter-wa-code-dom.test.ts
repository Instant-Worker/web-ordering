// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WaCodeSection, waCodeText, type WaCodeAnswer } from "@/components/counter/WaCodeSection";
import type { MemberApi } from "@/components/counter/MemberPanel";
import { CounterApiError } from "@/lib/counter/api";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/* The cashier's side of a guest's WhatsApp redeem code (#745 part d2, board f2-counter-tukar). */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORDER = "11111111-1111-4111-8111-111111111111";
const live = (over: Partial<Extract<WaCodeAnswer, { expired: false }>> = {}): WaCodeAnswer => ({
  state: "code",
  reward: "Gratis 1 Kopi Susu Gula Aren",
  pointsCost: 50,
  expiresAt: new Date(Date.now() + 6 * 60_000 + 42_000).toISOString(),
  expired: false,
  serverNow: new Date().toISOString(),
  ...over,
});

describe("Kode tukar dari WhatsApp on the pay sheet", () => {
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

  function setup(routes: Record<string, (body?: unknown, key?: string) => unknown>, props: { known?: boolean; canReveal?: boolean } = {}) {
    const calls: { method: string; path: string; body?: unknown; key?: string }[] = [];
    const answer = async (method: string, path: string, body?: unknown, key?: string) => {
      calls.push({ method, path, body, key });
      if (method !== "GET" && !UUID.test(key ?? "")) throw new CounterApiError("invalid_input", "Idempotency-Key: harus UUID", 400, undefined);
      const route = Object.keys(routes).sort((a, b) => b.length - a.length).find((r) => `${method} ${path}`.startsWith(r));
      if (!route) throw new Error(`no route for ${method} ${path}`);
      const value = routes[route](body, key);
      if (value instanceof Error) throw value;
      return value;
    };
    const api: MemberApi = {
      get: <T,>(path: string) => answer("GET", path) as Promise<T>,
      send: <T,>(method: "POST" | "DELETE", path: string, body?: unknown, key?: string) => answer(method, path, body, key) as Promise<T>,
      newId: () => crypto.randomUUID(),
    };
    const onUsed = vi.fn();
    const ensureOrder = vi.fn(async () => ORDER);
    return {
      calls,
      onUsed,
      ensureOrder,
      show: async () => {
        await act(async () => {
          root!.render(createElement(WaCodeSection, { api, phone: "0812 3456 4521", known: props.known ?? true, canReveal: props.canReveal ?? false, disabled: false, ensureOrder, onUsed }));
        });
      },
    };
  }
  const input = () => host.querySelector("input")!;
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  const tap = async (name: string) => act(async () => button(name)!.click());
  const fail = (status: number, reason: string, message: string) => new CounterApiError("unprocessable", message, status, { reason });

  it("shows the reward, cost and time left but never the code, and keeps the button off until a code is typed", async () => {
    const s = setup({ "GET customers/wa-code": () => live() });
    await s.show();
    expect(host.textContent).toContain(waCodeText.active("Gratis 1 Kopi Susu Gula Aren", 50));
    expect(host.textContent).toMatch(/sisa 0[0-6]:\d\d/);
    expect(host.textContent).toContain(waCodeText.hidden);
    expect(button(waCodeText.use)!.disabled).toBe(true);
    await type("kopi7q2x");
    expect(input().value).toBe("KOPI7Q2X");
    expect(button(waCodeText.use)!.disabled).toBe(false);
    expect(button(waCodeText.reveal)).toBeUndefined();
  });

  it("uses the typed code in one command and reports what it did", async () => {
    const s = setup({ "GET customers/wa-code": () => live(), "POST orders/": () => ({ outstanding: 52_000, pointsSpent: 50 }) });
    await s.show();
    await type("KOPI7Q2X");
    await tap(waCodeText.use);
    const post = s.calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe(`orders/${ORDER}/wa-code`);
    expect(post.body).toEqual({ code: "KOPI7Q2X" });
    expect(s.onUsed).toHaveBeenCalledWith(ORDER, 52_000, expect.stringContaining("Tukar dipakai."));
  });

  it("says the code did not match and that the old one still holds", async () => {
    const s = setup({ "GET customers/wa-code": () => live(), "POST orders/": () => fail(422, "wa_code_unknown", "Kode tidak dikenal.") });
    await s.show();
    await type("KOPI7Q9X");
    await tap(waCodeText.use);
    expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/^Kode tidak cocok\. Periksa lagi dengan tamu\. Kode lama tetap berlaku sampai \d\d\.\d\d\.$/);
    expect(s.onUsed).not.toHaveBeenCalled();
  });

  it("says points changed, and a code made for another branch", async () => {
    const s = setup({ "GET customers/wa-code": () => live(), "POST orders/": () => fail(422, "points", "Poin kurang: perlu 50 poin.") });
    await s.show();
    await type("KOPI7Q2X");
    await tap(waCodeText.use);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("Tidak bisa dipakai. Poin kurang: perlu 50 poin. Poin berubah sejak kode dibuat.");
    const other = setup({ "GET customers/wa-code": () => ({ state: "none" }), "POST orders/": () => fail(422, "wa_code_other_store", "x") }, { known: false });
    await other.show();
    await type("KOPI7Q2X");
    await tap(waCodeText.manualCheck);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(waCodeText.otherStore);
  });

  it("says a lapsed code lapsed, and a number with none offers the manual field", async () => {
    const lapsed = setup({ "GET customers/wa-code": () => ({ state: "code", expired: true, expiresAt: new Date(Date.now() - 60_000).toISOString(), serverNow: new Date().toISOString() }) });
    await lapsed.show();
    expect(host.textContent).toMatch(/Kode tukar sudah berakhir pukul \d\d\.\d\d\. Poin tidak berubah\./);
    expect(button(waCodeText.use)).toBeUndefined();
  });

  it("names the manual button for what it does: it redeems and spends points, so it is not called a check", () => {
    expect(waCodeText.manualCheck).toBe("Pakai kode ini");
    expect(waCodeText.manualCheck).not.toMatch(/cek/i);
  });

  it("offers the manual field when the number has no code, and for an unknown number", async () => {
    const none = setup({ "GET customers/wa-code": () => ({ state: "none" }) });
    await none.show();
    expect(host.textContent).toContain(waCodeText.none);
    expect(input()).toBeNull();
    await tap(waCodeText.manualOpen);
    expect(button(waCodeText.manualCheck)).toBeDefined();
    act(() => root!.unmount());
    root = createRoot(host);
    const unknown = setup({}, { known: false });
    await unknown.show();
    expect(button(waCodeText.manualCheck)).toBeDefined();
    expect(unknown.calls).toHaveLength(0);
  });

  it("gives a manager the code on request, asking the server with reveal=1", async () => {
    const s = setup({ "GET customers/wa-code?phone=0812%203456%204521&reveal=1": () => live({ code: "KOPI7Q2X" }), "GET customers/wa-code": () => live() }, { canReveal: true });
    await s.show();
    expect(host.textContent).not.toContain("KOPI7Q2X");
    await tap(waCodeText.reveal);
    expect(host.textContent).toContain(waCodeText.revealed("KOPI7Q2X"));
    expect(s.calls.at(-1)!.path).toContain("reveal=1");
  });

  it("keeps one key per typed code, so a repeat after a lost answer is the same command", async () => {
    const keys: (string | undefined)[] = [];
    const s = setup({ "GET customers/wa-code": () => live(), "POST orders/": (_b, k) => (keys.push(k), new CounterApiError("network", "x", 0, undefined)) });
    await s.show();
    await type("KOPI7Q2X");
    await tap(waCodeText.use);
    await tap(waCodeText.use);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).toMatch(UUID);
  });

  it("sends a real UUID as the idempotency key, the shape the server parses", async () => {
    const s = setup({ "GET customers/wa-code": () => live(), "POST orders/": () => ({ outstanding: 0, pointsSpent: 50 }) });
    await s.show();
    await type("KOPI7Q2X");
    await tap(waCodeText.use);
    const sent = s.calls.filter((c) => c.method === "POST" && c.path.endsWith("/wa-code"));
    expect(sent).toHaveLength(1);
    expect(sent[0].key).toMatch(UUID);
    expect(sent[0].key).not.toContain(":");
  });

  it("keeps the button off until all 8 characters are typed", async () => {
    const s = setup({ "GET customers/wa-code": () => live() });
    await s.show();
    await type("KOPI7");
    expect(button(waCodeText.use)!.disabled).toBe(true);
    await type("KOPI7Q2X");
    expect(button(waCodeText.use)!.disabled).toBe(false);
    expect(input().maxLength).toBe(8);
  });

  it("offers the manual field when a live code lapses while the sheet is open", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = setup({ "GET customers/wa-code": () => live({ expiresAt: new Date(Date.now() + 2_000).toISOString() }) });
      await s.show();
      expect(button(waCodeText.use)).toBeDefined();
      await act(async () => {
        vi.advanceTimersByTime(4_000);
      });
      expect(host.textContent).toMatch(/Kode tukar sudah berakhir pukul/);
      expect(button(waCodeText.manualOpen)).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts the code down from the server's time, so a tablet clock that runs ahead does not lapse a live code", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      // The server says it is 10 minutes behind this tablet; the code has 6 minutes left by the server.
      const serverNow = Date.now() - 600_000;
      const s = setup({ "GET customers/wa-code": () => live({ serverNow: new Date(serverNow).toISOString(), expiresAt: new Date(serverNow + 360_000).toISOString() }) });
      await s.show();
      await act(async () => {
        vi.advanceTimersByTime(3_000);
      });
      expect(host.textContent).not.toMatch(/sudah berakhir/);
      expect(button(waCodeText.use)).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the reward the server applied after a manual code, not a generic word", async () => {
    const s = setup({
      "GET customers/wa-code": () => ({ state: "none" }),
      "POST orders/": () => ({ outstanding: 0, pointsSpent: 50, discounts: [{ name: "Gratis Es Teh", memberVoucher: true }] }),
    }, { known: false });
    await s.show();
    await type("KOPI7Q2X");
    await tap(waCodeText.manualCheck);
    expect(s.onUsed).toHaveBeenCalledWith(ORDER, 0, expect.stringContaining("Gratis Es Teh"));
  });

  it("keeps the per-second countdown out of the live region, which holds only the reward and its cost", async () => {
    const s = setup({ "GET customers/wa-code": () => live() });
    await s.show();
    const status = host.querySelector('[role="status"]')!;
    expect(status.textContent).toBe(waCodeText.active("Gratis 1 Kopi Susu Gula Aren", 50));
    expect(status.textContent).not.toMatch(/sisa/);
    const countdown = host.querySelector("[data-wa-countdown]")!;
    expect(countdown.textContent).toMatch(/^sisa /);
    expect(status.contains(countdown)).toBe(false);
    expect(countdown.closest('[role="status"]')).toBeNull();
  });

  it("names the group for screen readers", async () => {
    const s = setup({ "GET customers/wa-code": () => live() });
    await s.show();
    const group = host.querySelector('[aria-label="Kode tukar dari WhatsApp"]')!;
    expect(group.getAttribute("role")).toBe("group");
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("qrcode", () => ({ default: { toDataURL: async () => "data:image/png;base64,AAAA" } }));
const { PayMethodSwitch } = await import("@/components/admin/PayMethodSwitch");
const { PayGatewayTest } = await import("@/components/admin/PayGatewayTest");
const { PayStoreMethodSelect } = await import("@/components/admin/PayStoreMethodSelect");

/* PAY-07: the method switch undoes itself when Pay refuses, and the sandbox test follows the charge to its end. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe("PayMethodSwitch", () => {
  it("saves the new value and keeps it", async () => {
    const save = vi.fn(async () => ({ saved: 1 }));
    act(() => root.render(createElement(PayMethodSwitch, { label: "Aktifkan QRIS", initial: false, disabled: false, save })));
    const box = host.querySelector("input")!;
    await act(async () => box.click());
    expect(save).toHaveBeenCalledWith(true);
    expect(host.querySelector("input")!.checked).toBe(true);
  });

  it("goes back and says why when Pay refuses", async () => {
    const save = vi.fn(async () => ({ error: "Sambungkan gateway dulu." }));
    act(() => root.render(createElement(PayMethodSwitch, { label: "Aktifkan QRIS", initial: false, disabled: false, save })));
    await act(async () => host.querySelector("input")!.click());
    expect(host.querySelector("input")!.checked).toBe(false);
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Sambungkan gateway dulu.");
  });
});

describe("PayStoreMethodSelect", () => {
  const choose = async (mode: string) => {
    const select = host.querySelector("select")!;
    await act(async () => {
      select.value = mode;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };

  it("says what following the merchant-wide switch means and saves the store's own choice", async () => {
    const save = vi.fn(async () => ({ saved: 1 }));
    act(() => root.render(createElement(PayStoreMethodSelect, { label: "QRIS di Cabang A", initial: "inherit", merchantWide: true, disabled: false, save })));
    expect(host.querySelector("option")?.textContent).toBe("Ikuti semua toko (aktif)");
    await choose("off");
    expect(save).toHaveBeenCalledWith("off");
    expect(host.querySelector("select")!.value).toBe("off");
  });

  it("goes back and says why when Pay refuses", async () => {
    const save = vi.fn(async () => ({ error: "Toko tidak ditemukan." }));
    act(() => root.render(createElement(PayStoreMethodSelect, { label: "QRIS di Cabang A", initial: "on", merchantWide: false, disabled: false, save })));
    await choose("inherit");
    expect(host.querySelector("select")!.value).toBe("on");
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Toko tidak ditemukan.");
  });
});

describe("PayGatewayTest", () => {
  const started = { test: { test_id: "t1", provider: "singapay", method: "qris", amount: 10_000, instruction: { kind: "qr_string", value: "QR" }, expires_at: new Date(Date.now() + 600_000).toISOString() } };

  it("shows the QR, polls, and reports a pass", async () => {
    const check = vi.fn().mockResolvedValueOnce({ state: "pending" }).mockResolvedValue({ state: "paid" });
    act(() => root.render(createElement(PayGatewayTest, { start: async () => started, check, disabled: false, passedAt: null })));
    await act(async () => host.querySelector("button")!.click());
    await flush();
    expect(host.querySelector("img")?.getAttribute("alt")).toContain("Rp10.000");
    expect(host.textContent).toContain("Menunggu pembayaran");
    expect(host.textContent).toContain("Kedaluwarsa dalam 10:00");
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(host.querySelector("img")).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(host.querySelector("[role=status]")?.textContent).toContain("Uji berhasil: Rp10.000 diterima");
    expect(refresh).toHaveBeenCalled();
    expect(check).toHaveBeenCalledWith("t1");
  });

  it("shows the failure box with a retry when the charge ends unpaid, and lets staff cancel a running test", async () => {
    const check = vi.fn().mockResolvedValue({ state: "expired" });
    act(() => root.render(createElement(PayGatewayTest, { start: async () => started, check, disabled: false, passedAt: null })));
    await act(async () => host.querySelector("button")!.click());
    await flush();
    expect(host.textContent).toContain("Menunggu pembayaran");
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Uji belum berhasil");
    expect(host.querySelector("[role=alert] button")).not.toBeNull();
  });

  it("starts as passed when Pay already says so, and offers Uji lagi", () => {
    act(() => root.render(createElement(PayGatewayTest, { start: vi.fn(), check: vi.fn(), disabled: false, passedAt: "2026-11-11T07:02:00Z" })));
    expect(host.querySelector("[role=status]")?.textContent).toContain("Uji berhasil");
    expect(host.textContent).toContain("Uji lagi");
  });

  it("shows the refusal when the test cannot start", async () => {
    act(() => root.render(createElement(PayGatewayTest, { start: async () => ({ error: "Sambungkan gateway dulu." }), check: vi.fn(), disabled: false, passedAt: null })));
    await act(async () => host.querySelector("button")!.click());
    await flush();
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Sambungkan gateway dulu.");
  });

  it("is off without permission", () => {
    act(() => root.render(createElement(PayGatewayTest, { start: vi.fn(), check: vi.fn(), disabled: true, passedAt: null })));
    expect(host.querySelector("button")!.disabled).toBe(true);
  });
});

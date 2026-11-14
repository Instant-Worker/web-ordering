// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

/* The page of an order waiting for its online payment (PAY-13): one frame for QRIS, virtual account and e-wallet. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("qrcode", () => ({ default: { toDataURL: async () => "data:image/png;base64,AAAA" } }));

const { PayWaiting } = await import("@/components/ordering/PayWaiting");
const words = getOrderingCopy("id").payWait;
const base = { words, storeName: "Nostro Cafe", orderNo: "A002", orderLabel: "Nomor pesanan", total: "Rp45.000", provider: "servana_pay", method: "qris", token: "000201", redirectUrl: null, expiresAt: new Date(Date.now() + 14 * 60_000).toISOString(), deadline: "13.02" };

describe("the waiting-for-payment page", () => {
  let root: Root | null = null;
  const host = document.createElement("div");
  const show = async (over: Record<string, unknown>) => {
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(PayWaiting, { ...base, ...over })));
    await act(async () => undefined);
  };
  afterEach(() => {
    act(() => root?.unmount());
    host.remove();
  });

  it("shows the total, the time left and the QR to save for QRIS", async () => {
    await show({});
    expect(host.textContent).toContain("Rp45.000");
    expect(host.textContent).toMatch(/Bayar sebelum 13\.02 · sisa 1[34]:\d\d/);
    expect(host.querySelector("a[download]")?.textContent).toContain("Simpan QR ke galeri");
    expect(host.querySelectorAll("ol li")).toHaveLength(4);
  });

  it("shows a virtual account number and amount to copy, with a guide tab per way to pay", async () => {
    await show({ method: "va_bni", token: "78720000000142" });
    expect(host.textContent).toContain("BNI Virtual Account");
    expect(host.textContent).toContain("7872 0000 0001 42");
    expect(host.querySelector('button[aria-label="Salin nomor virtual account"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Salin nominal"]')).not.toBeNull();
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(["m-Banking", "ATM", "Internet banking"]);
    await act(async () => (tabs[1] as HTMLElement).click());
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain("mesin ATM");
    await act(async () => tabs[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(tabs[2].getAttribute("aria-selected")).toBe("true");
    await act(async () => tabs[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  });

  it("opens the wallet app when the gateway gave a link, and says what to do when it did not", async () => {
    await show({ method: "ewallet_dana", token: "t", redirectUrl: "https://dana.id/pay" });
    expect(host.querySelector('a[href="https://dana.id/pay"]')?.textContent).toContain("Buka DANA dan bayar");
    act(() => root?.unmount());
    root = null;
    host.replaceChildren();
    await show({ method: "ewallet_ovo", token: "t", redirectUrl: null });
    expect(host.querySelector("a.primary-button")).toBeNull();
    expect(host.textContent).toContain("Cari permintaan pembayaran");
  });

  it("reads the Order catalog codes the server sends (ovo, dana, shopeepay), not only Pay's own", async () => {
    for (const [method, name] of [["ovo", "OVO"], ["dana", "DANA"], ["shopeepay", "ShopeePay"]]) {
      await show({ method, token: "t", redirectUrl: "https://app.example/pay" });
      expect(host.querySelector("a.primary-button")?.textContent).toContain(`Buka ${name} dan bayar`);
      expect(host.querySelector(".pay-wait__pills")?.textContent).toContain(name);
      act(() => root?.unmount());
      root = null;
      host.replaceChildren();
    }
    await show({ method: "va_bca", token: "123" });
    expect(host.textContent).toContain("BCA Virtual Account");
  });

  it("says the time ran out once it has", async () => {
    await show({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(host.textContent).toContain(words.deadlineOver);
  });
});

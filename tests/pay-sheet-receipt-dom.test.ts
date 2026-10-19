// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReceiptNote, type ReceiptState } from "@/components/counter/PaySheet";

/*
 * The receipt line on the pay sheet's "Lunas" screen (review 5566763486 of #358). A QRIS answer a moment
 * after settlement may not know yet whether the receipt was queued (`printPending`): the line must not
 * say it was sent, must ask the server once more after the window, and then say what the server says.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = { printError?: string | null; printSkipped?: "takeaway_receipt_off"; printPending?: true };
const pending: ReceiptState = { printError: null, printSkipped: false, printPending: true };

describe("the pay sheet's receipt line", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const show = (initial: ReceiptState, recheck?: () => Promise<Answer>) =>
    act(() => root!.render(createElement(ReceiptNote, { initial, qris: true, recheck, recheckMs: 6_000 })));
  /** Runs the re-read's timer and lets its answer land. */
  const pass = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  it("says the receipt is being sent, not that it was sent, while the server does not know yet", async () => {
    const recheck = vi.fn<() => Promise<Answer>>().mockResolvedValue({ printError: null });
    show(pending, recheck);
    expect(host.textContent).toContain("Struk sedang dikirim ke printer.");
    expect(host.textContent).not.toContain("Struk dikirim ke printer kasir");
    await pass(5_999);
    expect(recheck).not.toHaveBeenCalled();
    await pass(1);
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Struk dikirim ke printer kasir.");
  });

  it("shows the error the re-read reports when the job was never written", async () => {
    show(pending, () => Promise.resolve({ printError: "Struk belum masuk antrean cetak." }));
    await pass(6_000);
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Struk tidak tercetak: Struk belum masuk antrean cetak.");
  });

  it("asks once, and says it could not check rather than claim either way when the re-read fails or is still pending", async () => {
    const recheck = vi.fn<() => Promise<Answer>>().mockResolvedValue({ printError: null, printPending: true });
    show(pending, recheck);
    await pass(30_000);
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Status struk belum bisa dicek.");
    expect(host.textContent).not.toContain("Struk dikirim ke printer kasir");

    act(() => root!.unmount());
    root = createRoot(host);
    show(pending, () => Promise.reject(new Error("offline")));
    await pass(6_000);
    expect(host.textContent).toContain("Status struk belum bisa dicek.");
  });

  it("does not ask again for an answer that was already decided", async () => {
    const recheck = vi.fn<() => Promise<Answer>>();
    show({ printError: null, printSkipped: false, printPending: false }, recheck);
    await pass(30_000);
    expect(recheck).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Struk dikirim ke printer kasir.");
  });
});

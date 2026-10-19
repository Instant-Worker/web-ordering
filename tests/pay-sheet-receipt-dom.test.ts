// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReceiptNote, receiptRecheckDelay, type ReceiptState } from "@/components/counter/PaySheet";

/*
 * The receipt line on the pay sheet's "Lunas" screen (reviews 5566763486 and 5566940276 of #358). A QRIS
 * answer a moment after settlement may not know yet whether the receipt was queued (`printPending`). The
 * line must not say it was sent; it asks again just after the deadline the server sent
 * (`printPendingUntil`), so the window lives only on the server; a read that fails is tried again; and
 * after it gives up, the cashier can ask again.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = { printError?: string | null; printSkipped?: "takeaway_receipt_off"; printPending?: true; printPendingUntil?: string };
const START = Date.parse("2026-10-19T12:00:00+07:00");
const at = (ms: number) => new Date(START + ms).toISOString();
const pendingUntil = (ms: number): ReceiptState => ({ printError: null, printSkipped: false, printPending: true, pendingUntil: at(ms) });

describe("the pay sheet's receipt line", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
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

  const show = (initial: ReceiptState, recheck?: () => Promise<Answer>) => act(() => root!.render(createElement(ReceiptNote, { initial, qris: true, recheck })));
  /** Moves the clock in small steps, letting each answer's state and next timer land, as on a real tablet. */
  const pass = async (ms: number) => {
    for (let done = 0; done < ms; ) {
      const step = Math.min(100, ms - done);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(step);
      });
      done += step;
    }
  };

  it("asks again just after the server's deadline, whatever the deadline is, and says it is being sent meanwhile", async () => {
    for (const window of [4_000, 9_000]) {
      const recheck = vi.fn<() => Promise<Answer>>().mockResolvedValue({ printError: null });
      vi.setSystemTime(START);
      act(() => root!.unmount());
      root = createRoot(host);
      show(pendingUntil(window), recheck);
      expect(host.textContent).toContain("Struk sedang dikirim ke printer.");
      expect(host.textContent).not.toContain("Struk dikirim ke printer kasir");
      await pass(window + 499);
      expect(recheck).not.toHaveBeenCalled();
      await pass(1);
      expect(recheck).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain("Struk dikirim ke printer kasir.");
    }
  });

  it("shows the error the re-read reports when the job was never written", async () => {
    show(pendingUntil(5_000), () => Promise.resolve({ printError: "Struk belum masuk antrean cetak." }));
    await pass(5_500);
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Struk tidak tercetak: Struk belum masuk antrean cetak.");
  });

  it("tries a failed re-read again a few seconds later instead of giving up on a dropped connection", async () => {
    const recheck = vi.fn<() => Promise<Answer>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ printError: null });
    show(pendingUntil(5_000), recheck);
    await pass(5_500);
    expect(recheck).toHaveBeenCalledTimes(1);
    // The server never said "sedang dikirim" on this read: the line says it is asking again (review 5567198814 of #369).
    expect(host.textContent).toContain("Status struk belum terbaca. Dicek lagi sebentar.");
    expect(host.textContent).not.toContain("Struk sedang dikirim ke printer.");
    expect(host.textContent).not.toContain("belum bisa dicek");
    await pass(3_000);
    expect(recheck).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Struk dikirim ke printer kasir.");
  });

  it("gives up after a few reads, says it could not check, and asks once more when the cashier taps Cek lagi", async () => {
    const recheck = vi.fn<() => Promise<Answer>>().mockRejectedValue(new Error("offline"));
    show(pendingUntil(5_000), recheck);
    await pass(60_000);
    expect(recheck).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain("Status struk belum bisa dicek.");
    expect(host.textContent).not.toContain("Struk dikirim ke printer kasir");

    recheck.mockResolvedValue({ printError: null });
    const again = [...host.querySelectorAll("button")].find((b) => b.textContent === "Cek lagi")!;
    await act(async () => {
      again.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(recheck).toHaveBeenCalledTimes(4);
    expect(host.textContent).toContain("Struk dikirim ke printer kasir.");
  });

  it("follows a new deadline when the re-read is still pending, and does not ask for an answer already decided", async () => {
    const recheck = vi.fn<() => Promise<Answer>>().mockResolvedValueOnce({ printError: null, printPending: true, printPendingUntil: at(8_000) }).mockResolvedValue({ printError: null });
    show(pendingUntil(2_000), recheck);
    await pass(2_500);
    expect(recheck).toHaveBeenCalledTimes(1);
    // Its new deadline is 8 s; asked just after it, at 8.5 s.
    await pass(5_999);
    expect(recheck).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(recheck).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Struk dikirim ke printer kasir.");

    const idle = vi.fn<() => Promise<Answer>>();
    act(() => root!.unmount());
    root = createRoot(host);
    show({ printError: null, printSkipped: false, printPending: false, pendingUntil: null }, idle);
    await pass(30_000);
    expect(idle).not.toHaveBeenCalled();
  });

  it("waits at least a second, and backs off when the tablet's clock already reads past the server's deadline", () => {
    expect(receiptRecheckDelay(at(5_000), START)).toBe(5_500);
    expect(receiptRecheckDelay(at(5_000), START + 4_800)).toBe(1_000);
    // A fast tablet clock: the retry pace, so three reads cross the server's window (review 5567198814 of #369).
    expect(receiptRecheckDelay(at(5_000), START + 5_000)).toBe(3_000);
    expect(receiptRecheckDelay(at(5_000), START + 60_000)).toBe(3_000);
    expect(receiptRecheckDelay(null, START)).toBe(1_000);
  });

  it("does not use up its reads inside the server's window when the tablet's clock runs a minute fast", async () => {
    // The server queues the receipt at its 5 s; the tablet reads its deadline as a minute ago.
    vi.setSystemTime(START + 60_000);
    let serverNow = START;
    const recheck = vi.fn<() => Promise<Answer>>().mockImplementation(async () =>
      serverNow < START + 5_000 ? { printPending: true, printPendingUntil: at(5_000) } : { printError: null },
    );
    show(pendingUntil(5_000), recheck);
    for (let i = 0; i < 100; i++) {
      await pass(100);
      serverNow += 100;
    }
    expect(host.textContent).toContain("Struk dikirim ke printer kasir.");
    expect(host.textContent).not.toContain("belum bisa dicek");
  });
});

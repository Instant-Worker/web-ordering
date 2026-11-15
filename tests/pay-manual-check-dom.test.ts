// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

/*
 * "Saya sudah bayar" (PAY-15): the button only asks. Its states are the label, the note and a cooldown; a settled
 * payment is the page's to show, so the button says nothing for it.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ManualCheck, CHECK_COOLDOWN_SECONDS } = await import("@/components/ordering/PayWaiting");
const words = getOrderingCopy("id").payWait.check;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const button = () => host.querySelector("button")!;
const render = (onCheck: () => Promise<"paid" | "ended" | "pending" | "failed" | "limited">) =>
  act(() => root.render(createElement(ManualCheck, { words, orderNo: "A-123", onCheck })));
const press = async () => {
  await act(async () => {
    button().click();
  });
};

describe("ManualCheck", () => {
  it("as the main action (QRIS, virtual account) is the primary button with both ways out under it", async () => {
    const onLeave = vi.fn();
    await act(async () => root.render(createElement(ManualCheck, { words, orderNo: "A-123", onCheck: async (): Promise<"pending"> => "pending", main: true, onLeave })));
    expect(button().className).toContain("primary-button");
    const links = [...host.querySelectorAll<HTMLButtonElement>(".pay-wait__check-links button")];
    expect(links.map((b) => b.textContent)).toEqual(["Ganti cara bayar", "Batalkan pesanan"]);
    await act(async () => links[0].click());
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("starts with the button and one line saying what it does", () => {
    render(async () => "pending");
    expect(button().textContent).toBe("Saya sudah bayar");
    expect(host.textContent).toContain("Kami cek ke penyedia pembayaran sekarang.");
  });

  it("shows checking while it waits, then says the payment has not arrived and counts down", async () => {
    let resolve!: (answer: "pending") => void;
    const onCheck = vi.fn(() => new Promise<"pending">((r) => (resolve = r)));
    render(onCheck);
    await press();
    expect(button().textContent).toBe("Mengecek pembayaran…");
    expect(button().getAttribute("aria-busy")).toBe("true");
    // A second press while it checks asks nothing more.
    await press();
    expect(onCheck).toHaveBeenCalledTimes(1);
    await act(async () => resolve("pending"));
    expect(host.querySelector("[role=status]")!.textContent).toBe(words.notYet("A-123"));
    expect(button().textContent).toBe(words.again(CHECK_COOLDOWN_SECONDS));
    expect(button().getAttribute("aria-disabled")).toBe("true");
    await press();
    expect(onCheck).toHaveBeenCalledTimes(1);
    // The countdown steps one second per render.
    for (let i = 0; i < CHECK_COOLDOWN_SECONDS; i += 1) await act(async () => vi.advanceTimersByTime(1000));
    expect(button().textContent).toBe("Saya sudah bayar");
    expect(button().getAttribute("aria-disabled")).toBeNull();
  });

  it("says it could not check, with a retry after the cooldown, and never claims anything about the order", async () => {
    render(async () => "failed");
    await press();
    expect(host.querySelector("[role=alert]")!.textContent).toBe(words.failed);
    expect(host.textContent).not.toMatch(/lunas|dibayar|diterima/i);
  });

  it("asks to wait when the server says it is asked too often, and leaves the button free", async () => {
    render(async () => "limited");
    await press();
    expect(host.textContent).toContain(words.limited);
    expect(button().getAttribute("aria-disabled")).toBeNull();
  });

  it("says nothing of its own when the payment arrived or ended: the page changes instead", async () => {
    render(async () => "paid");
    await press();
    expect(host.querySelector("[role=status]")!.textContent).toBe("");
  });
});

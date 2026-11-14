// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOrderingCopy } from "@/lib/ordering/copy";

/* Going back from a payment still open asks first; only a confirmed leave cancels, and a payment that arrived first is not cancelled. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { PayLeaveGuard } = await import("@/components/ordering/PayLeaveGuard");
const words = getOrderingCopy("id").payWait.leave;

describe("the back guard of the payment page", () => {
  let root: Root | null = null;
  const host = document.createElement("div");
  const mount = async (onLeave: () => Promise<"cancelled" | "paid" | "failed">, onLeft = vi.fn(), kind: "qr" | "va" | "wallet" | "card" = "qr") => {
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(PayLeaveGuard, { words, kind, wallet: "DANA", onLeave, onLeft })));
    return onLeft;
  };
  const back = () => act(async () => void window.dispatchEvent(new PopStateEvent("popstate")));
  const dialog = () => document.querySelector('[role="alertdialog"]');
  const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host.remove();
    window.history.replaceState(null, "");
  });

  it("keeps a guard entry in the history and shows nothing until the guest goes back", async () => {
    const before = window.history.length;
    await mount(async () => "cancelled");
    expect(window.history.length).toBe(before + 1);
    expect(dialog()).toBeNull();
  });

  it("asks before leaving, named for the method, and stays when the guest says so", async () => {
    const onLeave = vi.fn(async () => "cancelled" as const);
    await mount(onLeave);
    await back();
    expect(dialog()?.textContent).toContain("Keluar dari halaman QR?");
    expect(dialog()?.textContent).toContain("tidak bisa dibayar lagi");
    await act(async () => button(words.stay).click());
    expect(dialog()).toBeNull();
    expect(onLeave).not.toHaveBeenCalled();
  });

  it.each([["va", "halaman virtual account"], ["wallet", "halaman DANA"], ["card", "halaman kartu"]] as const)("is asked for %s too", async (kind, place) => {
    await mount(async () => "cancelled", vi.fn(), kind);
    await back();
    expect(dialog()?.textContent).toContain(`Keluar dari ${place}?`);
  });

  it("cancels and leaves only once confirmed", async () => {
    const onLeave = vi.fn(async () => "cancelled" as const);
    const onLeft = await mount(onLeave);
    await back();
    await act(async () => button(words.confirm).click());
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onLeft).toHaveBeenCalledTimes(1);
  });

  it("stays and says so when the payment could not be cancelled, and lets the guest try again", async () => {
    const onLeave = vi.fn<() => Promise<"cancelled" | "paid" | "failed">>().mockResolvedValueOnce("failed").mockResolvedValueOnce("cancelled");
    const onLeft = await mount(onLeave);
    await back();
    await act(async () => button(words.confirm).click());
    expect(dialog()?.textContent).toContain(words.failed);
    expect(onLeft).not.toHaveBeenCalled();
    await act(async () => button(words.retry).click());
    expect(onLeft).toHaveBeenCalledTimes(1);
  });

  it("does not leave when the payment arrived first", async () => {
    const onLeft = await mount(async () => "paid");
    await back();
    await act(async () => button(words.confirm).click());
    expect(onLeft).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it("asks the browser before a tab is closed or reloaded", async () => {
    await mount(async () => "cancelled");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

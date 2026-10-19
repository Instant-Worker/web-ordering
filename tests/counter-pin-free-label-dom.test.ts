// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatCountdown, PinFreeLabel } from "@/components/counter/PinFreeLabel";

/*
 * The order sheet's "Bisa dibatalkan tanpa PIN · 1:20" (#363). The countdown comes from the server's
 * `pinFree.until` and `serverNow`, never from the tablet's own clock, ends with no label, and is not
 * announced every second.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SERVER_NOW = "2026-10-19T05:00:40.000Z";
const UNTIL = "2026-10-19T05:02:00.000Z"; // 1:20 after SERVER_NOW

describe("the PIN-free label on the order sheet", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    // The tablet's clock is 7 minutes ahead of the server's: the label must not care.
    vi.setSystemTime(new Date(Date.parse(SERVER_NOW) + 7 * 60_000));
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

  const show = (pinFree: { until: string | null } | null, serverNow: string | undefined = SERVER_NOW, receivedAt: number | null = Date.now(), scope?: "order" | "item") =>
    act(() => {
      root!.render(createElement(PinFreeLabel, { pinFree, serverNow, receivedAt, scope }));
    });
  const label = () => host.querySelector(".c-pin-free");

  it("counts down from the server's numbers and goes once the 2 minutes are over", () => {
    show({ until: UNTIL });
    expect(label()?.textContent).toBe("Bisa dibatalkan tanpa PIN · 1:20");
    act(() => vi.advanceTimersByTime(20_000));
    expect(label()?.textContent).toBe("Bisa dibatalkan tanpa PIN · 1:00");
    act(() => vi.advanceTimersByTime(59_000));
    expect(label()?.textContent).toBe("Bisa dibatalkan tanpa PIN · 0:01");
    act(() => vi.advanceTimersByTime(1_000));
    expect(label()).toBeNull();
    expect(host.textContent).toBe("");
  });

  it("starts again from a newer read of the order", () => {
    show({ until: UNTIL });
    act(() => vi.advanceTimersByTime(30_000));
    // The poll answers 10 seconds later on the server's clock than this device counted.
    show({ until: UNTIL }, "2026-10-19T05:01:20.000Z");
    expect(label()?.textContent).toBe("Bisa dibatalkan tanpa PIN · 0:40");
  });

  it("counts from when the answer arrived, not from when the label mounted (review 5569461243 of #380)", () => {
    // The answer came 30 seconds ago; the sheet opens again on it now.
    show({ until: UNTIL }, SERVER_NOW, Date.now() - 30_000);
    expect(label()?.textContent).toBe("Bisa dibatalkan tanpa PIN · 0:50");
    act(() => vi.advanceTimersByTime(1_000));
    expect(label()?.textContent).toBe("Bisa dibatalkan tanpa PIN · 0:49");
    // An answer older than the window shows nothing at all.
    show({ until: UNTIL }, SERVER_NOW, Date.now() - 90_000);
    expect(label()).toBeNull();
  });

  it("speaks for the line alone when another open line already needs a PIN (review 5569461243 of #380)", () => {
    show({ until: UNTIL }, SERVER_NOW, Date.now(), "item");
    expect(label()?.textContent).toBe("Item ini bisa dibatalkan tanpa PIN · 1:20");
  });

  it("is a timer, not a live region, so it is read when reached and not announced every second", () => {
    show({ until: UNTIL });
    expect(label()?.getAttribute("role")).toBe("timer");
    expect(label()?.hasAttribute("aria-live")).toBe(false);
    expect(host.querySelector("[aria-live]")).toBeNull();
  });

  it("shows nothing for a line that already needs a PIN, or past its window", () => {
    show(null);
    expect(host.textContent).toBe("");
    show({ until: "2026-10-19T05:00:00.000Z" });
    expect(host.textContent).toBe("");
  });

  it("shows no countdown while a scheduled order is held for its release", () => {
    show({ until: null });
    expect(label()?.textContent).toBe("Bisa dibatalkan tanpa PIN");
    expect(label()?.getAttribute("role")).toBeNull();
  });

  it("guesses nothing when the server sent no time of its own", () => {
    act(() => root!.render(createElement(PinFreeLabel, { pinFree: { until: UNTIL }, serverNow: undefined, receivedAt: Date.now() })));
    expect(host.textContent).toBe("");
    show({ until: UNTIL }, SERVER_NOW, null);
    expect(host.textContent).toBe("");
  });

  it("formats minutes and seconds, a part second as a whole one", () => {
    expect(formatCountdown(80_000)).toBe("1:20");
    expect(formatCountdown(119_001)).toBe("2:00");
    expect(formatCountdown(500)).toBe("0:01");
    expect(formatCountdown(-1)).toBe("0:00");
  });
});

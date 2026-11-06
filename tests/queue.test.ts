import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { newlyReady, queueEntry, queueKey } from "@/lib/ordering/queue";

const entry = (over: Partial<Parameters<typeof queueEntry>[0]> = {}) => queueEntry({ buzzerNumber: null, orderNo: "A012", status: "preparing", ...over });

describe("queueEntry (ORD2-13b)", () => {
  it("shows the pager number, or the order's code when it has none, never both", () => {
    expect(entry({ buzzerNumber: 27 })).toEqual({ label: "27", kind: "buzzer", column: "preparing", taken: false });
    expect(entry()).toEqual({ label: "A012", kind: "code", column: "preparing", taken: false });
  });

  it("judges the number by checkBuzzer: a value outside 1 to 9999 falls back to the code", () => {
    expect(entry({ buzzerNumber: 0 }).kind).toBe("code");
    expect(entry({ buzzerNumber: 10000 }).kind).toBe("code");
    expect(entry({ buzzerNumber: 9999 }).label).toBe("9999");
  });

  it("puts an order in the column of its status, and marks a completed one as taken", () => {
    for (const status of ["placed", "sent_to_pos", "pos_failed", "preparing"]) expect(entry({ status }).column, status).toBe("preparing");
    expect(entry({ status: "ready" })).toMatchObject({ column: "ready", taken: false });
    expect(entry({ status: "completed" })).toMatchObject({ column: "ready", taken: true });
  });
});

describe("newlyReady", () => {
  const ready = (n: number) => entry({ buzzerNumber: n, status: "ready" });
  it("returns only the numbers that entered the ready column since the last poll", () => {
    const before = [entry({ buzzerNumber: 5 }), ready(7)];
    const after = [entry({ buzzerNumber: 5, status: "ready" }), ready(7), ready(9)];
    expect(newlyReady(before, after).map(queueKey)).toEqual(["buzzer:5", "buzzer:9"]);
  });
  it("does not flash a number that is only taken, or one that was already ready", () => {
    expect(newlyReady([ready(7)], [ready(7)])).toEqual([]);
    expect(newlyReady([], [entry({ buzzerNumber: 7, status: "completed" })])).toEqual([]);
  });
});

describe("queue screen styles", () => {
  const css = readFileSync("src/app/queue-display.css", "utf8");
  it("flashes for the ambient token and, under reduced motion, turns the animation off and keeps a still border", () => {
    expect(css).toMatch(/\.queue-card\[data-new\]\s*\{[^}]*animation:\s*queue-flash var\(--motion-ambient\)/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.queue-card\[data-new\]\s*\{\s*animation:\s*none;/);
    expect(css).toMatch(/\.queue-card\[data-new\]\s*\{[^}]*border-color:/);
  });
});

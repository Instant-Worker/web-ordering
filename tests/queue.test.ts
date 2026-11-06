import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { newlyReady, queueCardKey, queueEntries, queueEntry, queueKey, queuePage } from "@/lib/ordering/queue";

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

describe("queueEntries: a shared code shows the hour placed (WIB)", () => {
  const order = (orderNo: string, placedAt: string, over: Partial<Parameters<typeof queueEntry>[0]> = {}) => ({ buzzerNumber: null, orderNo, status: "preparing", placedAt: new Date(placedAt), ...over });
  it("leaves a code alone when it is the only one listed", () => {
    expect(queueEntries([order("A012", "2026-11-06T06:05:00Z")], "Asia/Jakarta")).toEqual([{ label: "A012", kind: "code", column: "preparing", taken: false }]);
  });
  it("gives both orders of a shared code their hour, and keeps their keys apart", () => {
    // 23:10 on one day and 02:40 on the next, both in the window: the daily sequence started again between them.
    const shown = queueEntries([order("A012", "2026-11-05T16:10:00Z"), order("A012", "2026-11-05T19:40:00Z"), order("A013", "2026-11-05T19:41:00Z")], "Asia/Jakarta");
    expect(shown.map((x) => x.time)).toEqual(["23:10", "02:40", undefined]);
    expect(new Set(shown.map(queueCardKey)).size).toBe(3);
  });
  it("does not announce a code again when its twin leaves and it loses its hour", () => {
    const twins = queueEntries([order("A012", "2026-11-05T16:10:00Z", { status: "ready" }), order("A012", "2026-11-05T19:40:00Z", { status: "ready" })], "Asia/Jakarta");
    const alone = queueEntries([order("A012", "2026-11-05T19:40:00Z", { status: "ready" })], "Asia/Jakarta");
    expect(newlyReady(twins, alone)).toEqual([]);
  });
  it("does not set an hour on pager numbers", () => {
    expect(queueEntries([order("A012", "2026-11-06T06:05:00Z", { buzzerNumber: 7 })], "Asia/Jakarta")[0]).not.toHaveProperty("time");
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
  it("flashes for the pulse token and, under reduced motion, turns the animation off and keeps a still border", () => {
    expect(css).toMatch(/\.queue-card\[data-new\]\s*\{[^}]*animation:\s*queue-flash var\(--motion-pulse\)/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.queue-card\[data-new\]\s*\{\s*animation:\s*none;/);
    expect(css).toMatch(/\.queue-card\[data-new\]\s*\{[^}]*border-color:/);
  });
});

describe("queuePage (#919)", () => {
  it("shows everything when it fits or when nothing is measured", () => {
    expect(queuePage(5, 12, 7)).toEqual({ from: 0, to: 5, page: 0, pages: 1 });
    expect(queuePage(72, 0, 3)).toEqual({ from: 0, to: 72, page: 0, pages: 1 });
    expect(queuePage(0, 12, 0)).toEqual({ from: 0, to: 0, page: 0, pages: 1 });
  });
  it("splits 72 numbers into pages that cover each one once, and wraps around", () => {
    const seen = [0, 1, 2, 3, 4, 5].map((turn) => queuePage(72, 14, turn));
    expect(seen.map((p) => p.pages)).toEqual([6, 6, 6, 6, 6, 6]);
    expect(seen.map((p) => [p.from, p.to])).toEqual([[0, 14], [14, 28], [28, 42], [42, 56], [56, 70], [70, 72]]);
    expect(queuePage(72, 14, 6).page).toBe(0);
  });
});

import { describe, expect, it, vi } from "vitest";

import {
  buildTickets,
  canUseKds,
  columnOf,
  KDS_DEFAULT_LATE_MIN,
  KDS_DEFAULT_WARN_MIN,
  thresholdError,
  timerLevel,
} from "@/server/kds/board";

vi.mock("server-only", () => ({}));

const T0 = new Date("2026-11-08T10:00:00+07:00");
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
const LIMITS = { warnMin: KDS_DEFAULT_WARN_MIN, lateMin: KDS_DEFAULT_LATE_MIN };

const row = (over: Record<string, unknown> = {}) =>
  ({
    id: "i1", orderId: "o1", orderNo: "A-1", queueNumber: "12", channel: "takeaway", tableCode: null, placedAt: T0, paidAt: null,
    kitchenReleaseAt: null, kitchenReleasedAt: null, name: "Nasi Goreng", qty: 1, note: null, orderNote: null, options: [],
    status: "queued", preparingAt: null, readyAt: null, servedAt: null, ...over,
  }) as Parameters<typeof buildTickets>[0][number];

describe("KDS timer", () => {
  it("marks HAMPIR and TERLAMBAT exactly at the limits", () => {
    expect(timerLevel(T0, at(8 * 60 - 1), LIMITS).level).toBe("ok");
    expect(timerLevel(T0, at(8 * 60), LIMITS).level).toBe("warn");
    expect(timerLevel(T0, at(15 * 60 - 1), LIMITS).level).toBe("warn");
    expect(timerLevel(T0, at(15 * 60), LIMITS).level).toBe("late");
  });
  it("never goes negative when the device clock is behind", () => {
    expect(timerLevel(at(30), T0, LIMITS)).toEqual({ seconds: 0, level: "ok" });
  });
  it("follows the store's own limits", () => {
    expect(timerLevel(T0, at(5 * 60), { warnMin: 3, lateMin: 5 }).level).toBe("late");
  });
});

describe("KDS limits", () => {
  it("accepts a sane pair and explains a bad one", () => {
    expect(thresholdError(8, 15)).toBeNull();
    expect(thresholdError(15, 15)).toMatch(/lebih besar/);
    expect(thresholdError(0, 15)).toMatch(/bilangan bulat/);
    expect(thresholdError(8, 241)).toMatch(/bilangan bulat/);
    expect(thresholdError(2.5, 15)).toMatch(/bilangan bulat/);
  });
});

describe("KDS tickets", () => {
  it("puts a ticket in the column of its least advanced item", () => {
    expect(columnOf(["ready", "queued"])).toBe("baru");
    expect(columnOf(["ready", "preparing"])).toBe("dimasak");
    expect(columnOf(["ready", "ready"])).toBe("siap");
  });
  it("groups items by order, oldest first", () => {
    const tickets = buildTickets([
      row({ id: "i3", orderId: "o2", orderNo: "A-2", placedAt: at(60) }),
      row({ id: "i1" }),
      row({ id: "i2", status: "preparing" }),
    ]);
    expect(tickets.map((t) => [t.orderNo, t.items.length, t.column])).toEqual([["A-1", 2, "baru"], ["A-2", 1, "baru"]]);
  });
  it("starts the timer when the order is paid, not when it was placed", () => {
    const [ticket] = buildTickets([row({ placedAt: T0, paidAt: at(600) })]);
    expect(ticket.arrivedAt).toEqual(at(600));
  });
  it("hides a scheduled order until it is released to the kitchen", () => {
    expect(buildTickets([row({ kitchenReleaseAt: at(3600) })])).toEqual([]);
    const [released] = buildTickets([row({ kitchenReleaseAt: at(3600), kitchenReleasedAt: at(3700) })]);
    expect(released.arrivedAt).toEqual(at(3700));
  });
});

describe("KDS access", () => {
  const kitchen = new Set(["order.kitchen"]);
  it("needs a kitchen or cashier permission", () => {
    expect(canUseKds(kitchen, "s1", null)).toBe(true);
    expect(canUseKds(new Set(["payment.take"]), "s1", null)).toBe(true);
    expect(canUseKds(new Set(["menu.read"]), "s1", null)).toBe(false);
  });
  it("is limited to the stores the staff member reaches", () => {
    expect(canUseKds(kitchen, "s2", new Set(["s1"]))).toBe(false);
    expect(canUseKds(kitchen, "s1", new Set(["s1"]))).toBe(true);
  });
  it("lets a platform admin through", () => {
    expect(canUseKds(new Set(), "s1", new Set(["s9"]), true)).toBe(true);
  });
});

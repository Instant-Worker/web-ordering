import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { GUEST_LIMITS, GuestOrderError, orderTooBig, parseGuestQuoteInput } = await import("@/server/order/place");

/*
 * ORD-13: a cart is cut off before a tree of options can run into millions of rows. 60 option rows per
 * item and 400 `order_items` rows per order (dishes and options together), refused as invalid_input.
 */

const MESSAGE = "Pesanan terlalu besar. Kurangi pilihan atau pisahkan jadi dua pesanan.";
const flat = (n: number) => Array.from({ length: n }, () => ({ optionId: randomUUID(), qty: 1 }));
const quote = (items: unknown[]) => parseGuestQuoteInput({ channel: "takeaway", items });
const item = (options: unknown[]) => ({ dishId: randomUUID(), qty: 1, options });
const refused = (items: unknown[]) => {
  try {
    quote(items);
  } catch (error) {
    expect(error).toBeInstanceOf(GuestOrderError);
    expect(error).toMatchObject({ code: "invalid_input", message: MESSAGE });
    return true;
  }
  return false;
};

describe("guest order size", () => {
  it("states the limits", () => {
    expect([GUEST_LIMITS.optionRowsPerItem, GUEST_LIMITS.orderRows]).toEqual([60, 400]);
  });

  it("takes 60 option rows on one item, counting those nested below, and refuses the 61st", () => {
    // A list holds 30 at most, so 60 rows take two levels. A parent counts as a row of its own.
    const parent = (children: number) => ({ optionId: randomUUID(), qty: 1, options: flat(children) });
    expect(refused([item([...flat(29), parent(30)])])).toBe(false); // 30 + 30
    expect(refused([item([parent(29), parent(29)])])).toBe(false); // 2 + 58
    expect(refused([item([parent(29), parent(30)])])).toBe(true); // 2 + 59 = 61
  });

  it("counts a deep tree and stops without reading all of it", () => {
    const wide = (depth: number): unknown[] => (depth === 0 ? [] : flat(30).map((o) => ({ ...o, options: wide(depth - 1) })));
    const started = Date.now();
    expect(refused([item(wide(3))])).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("allows 400 rows in an order and refuses the 401st, dishes included", () => {
    // 40 items: 40 dish rows + 360 option rows (9 x 40, 60 per item at most).
    // n option rows on one item; a list holds 30, so more than that takes a parent with children below.
    const rows = (n: number) => (n <= 30 ? flat(n) : [...flat(29), { optionId: randomUUID(), qty: 1, options: flat(n - 30) }]);
    const items = (perItem: number, count: number) => Array.from({ length: count }, () => item(rows(perItem)));
    expect(refused(items(9, 40))).toBe(false);
    expect(refused(items(9, 39).concat(items(10, 1)))).toBe(true);
    // 7 items of 60 option rows each would be 427 rows: the per-item limit holds, the order total stops it.
    expect(refused(items(60, 6).concat(item(rows(33))))).toBe(false);
    expect(refused(items(60, 6).concat(item(rows(34))))).toBe(true);
  });

  it("measures built lines the same way, for a cart that did not pass the parser", () => {
    const lines = (options: number) => [{ depth: 0 }, ...Array.from({ length: options }, (_, i) => ({ depth: 1 + (i % 3) }))];
    expect(orderTooBig(lines(60))).toBe(false);
    expect(orderTooBig(lines(61))).toBe(true);
    expect(orderTooBig(Array.from({ length: 400 }, () => ({ depth: 0 })))).toBe(false);
    expect(orderTooBig(Array.from({ length: 401 }, () => ({ depth: 0 })))).toBe(true);
    // Many items of 60 rows each: only the order total (400) stops them.
    expect(orderTooBig(Array.from({ length: 7 }, () => lines(60)).flat().concat(lines(60)))).toBe(true);
  });
});

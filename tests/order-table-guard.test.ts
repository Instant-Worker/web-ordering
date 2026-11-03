import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { getOrderingCopy } from "@/lib/ordering/copy";
import { requestQuote, sendOrder } from "@/lib/ordering/guest-order";
import { checkCartStore, checkCartTable, GuestOrderError, parseGuestOrderInput, parseGuestQuoteInput } from "@/server/order/place";
import type { CartLine } from "@/types/ordering";

/*
 * The cart's table on the way to the server (#473): #445 stopped a cart from moving to another store, but
 * the order still named no table. A checkout tab with table 3's cart, or a takeaway cart, went onto table
 * 10's bill when another tab scanned table 10. The order now says its table, null for none.
 */

const TABLE_3 = randomUUID();
const TABLE_10 = randomUUID();
const line = { id: "line-1", menuItemId: randomUUID(), menuItemName: "Es Teh Manis", quantity: 1, basePriceRupiah: 6_000, selectedModifierOptions: [], note: "" } as unknown as CartLine;
const body = (extra: Record<string, unknown> = {}) => ({
  idempotencyKey: randomUUID(),
  channel: "dine_in",
  items: [{ dishId: randomUUID(), qty: 1, options: [] }],
  expectedGrandTotal: 6_000,
  ...extra,
});

describe("the cart's table on the way to the server", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("puts the page's table, or null for none, in the order and in the quote", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ order: {}, quote: {} }), { status: 200 });
    });
    const storeId = randomUUID();
    await sendOrder("kedai", { idempotencyKey: randomUUID(), storeId, tableId: TABLE_3, modeId: null, serviceMode: "DINE_IN", lines: [line], customerName: "", customerPhone: "", expectedGrandTotal: 6_000 });
    await requestQuote("kedai", "DINE_IN", [line], { storeId, tableId: TABLE_3 });
    await sendOrder("kedai", { idempotencyKey: randomUUID(), storeId, tableId: null, modeId: null, serviceMode: "TAKEAWAY", lines: [line], customerName: "", customerPhone: "", expectedGrandTotal: 6_000 });
    await requestQuote("kedai", "TAKEAWAY", [line], { storeId, tableId: null });
    expect(sent.map((b) => ("tableId" in b ? b.tableId : "absent"))).toEqual([TABLE_3, TABLE_3, null, null]);
  });

  it("reads the table as an id, null, or absent from a page loaded before #473, and refuses anything else", () => {
    expect(parseGuestOrderInput(body({ tableId: TABLE_3 })).tableId).toBe(TABLE_3);
    expect(parseGuestQuoteInput(body({ tableId: null })).tableId).toBeNull();
    expect(parseGuestOrderInput(body()).tableId).toBeUndefined();
    expect(() => parseGuestOrderInput(body({ tableId: "10" }))).toThrow(GuestOrderError);
  });
});

describe("a cart from another table", () => {
  const code = (fn: () => void) => {
    try {
      fn();
      return null;
    } catch (error) {
      return (error as GuestOrderError).code;
    }
  };

  it("is refused, a takeaway cart at a table and a table's cart away from it included", () => {
    expect(code(() => checkCartTable(TABLE_10, TABLE_3))).toBe("table_changed");
    expect(code(() => checkCartTable(TABLE_10, null))).toBe("table_changed");
    expect(code(() => checkCartTable(null, TABLE_3))).toBe("table_changed");
  });

  it("does not echo the ids the page sent back in the error (#479 review)", () => {
    for (const fn of [() => checkCartTable(TABLE_10, TABLE_3), () => checkCartStore(TABLE_10, TABLE_3)]) {
      try {
        fn();
        throw new Error("not refused");
      } catch (error) {
        expect((error as GuestOrderError).details).toBeUndefined();
      }
    }
  });

  it("passes for the same table, for no table on both sides, and for a page that sends none", () => {
    expect(code(() => checkCartTable(TABLE_3, TABLE_3))).toBeNull();
    expect(code(() => checkCartTable(null, null))).toBeNull();
    expect(code(() => checkCartTable(TABLE_10, undefined))).toBeNull();
  });

  it("tells the guest the table changed and what to do, in both languages", () => {
    expect(getOrderingCopy("id").orderError.table_changed).toBe("Meja pesananmu berganti di tab lain. Muat ulang halaman, lalu periksa keranjang sebelum mengirim.");
    expect(getOrderingCopy("en").orderError.table_changed).toBe("Your order's table changed in another tab. Reload the page, then check your cart before sending.");
  });
});

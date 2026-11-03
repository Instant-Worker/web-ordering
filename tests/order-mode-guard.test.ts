import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { getOrderingCopy } from "@/lib/ordering/copy";
import { requestQuote, sendOrder } from "@/lib/ordering/guest-order";
import { checkCartMode, GuestOrderError, parseGuestOrderInput, parseGuestQuoteInput } from "@/server/order/place";
import type { CartLine } from "@/types/ordering";

/*
 * The cart's order mode on the way to the server (#487): a cart filled under one mode and sent while the
 * entry cookie points at another is refused, like a changed store (#417) or table (#473).
 */

const MODE_A = randomUUID();
const MODE_B = randomUUID();
const line = { id: "line-1", menuItemId: randomUUID(), menuItemName: "Es Teh Manis", quantity: 1, basePriceRupiah: 6_000, selectedModifierOptions: [], note: "" } as unknown as CartLine;
const body = (extra: Record<string, unknown> = {}) => ({
  idempotencyKey: randomUUID(),
  channel: "takeaway",
  items: [{ dishId: randomUUID(), qty: 1, options: [] }],
  expectedGrandTotal: 6_000,
  ...extra,
});
const code = (fn: () => void) => {
  try {
    fn();
    return null;
  } catch (error) {
    return (error as GuestOrderError).code;
  }
};

describe("the cart's order mode on the way to the server", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is refused when the cookie now points at another mode, or at none, and the other way round", () => {
    expect(code(() => checkCartMode(MODE_B, MODE_A))).toBe("mode_changed");
    expect(code(() => checkCartMode(MODE_B, null))).toBe("mode_changed");
    expect(code(() => checkCartMode(null, MODE_A))).toBe("mode_changed");
  });

  it("passes for the same mode, for no mode on both sides, and for a page that sends none", () => {
    expect(code(() => checkCartMode(MODE_A, MODE_A))).toBeNull();
    expect(code(() => checkCartMode(null, null))).toBeNull();
    expect(code(() => checkCartMode(MODE_B, undefined))).toBeNull();
  });

  it("reads the mode from the order and the quote, null for none, absent from an older page", () => {
    expect(parseGuestOrderInput(body({ modeId: MODE_A })).modeId).toBe(MODE_A);
    expect(parseGuestOrderInput(body({ modeId: null })).modeId).toBeNull();
    expect(parseGuestOrderInput(body()).modeId).toBeUndefined();
    expect(parseGuestQuoteInput({ channel: "takeaway", items: body().items, modeId: MODE_B }).modeId).toBe(MODE_B);
    expect(code(() => parseGuestOrderInput(body({ modeId: "not-a-uuid" })))).toBe("invalid_input");
  });

  it("puts the page's mode, or null for none, in the order and in the quote", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ order: {}, quote: {} }), { status: 200 });
    });
    const storeId = randomUUID();
    await sendOrder("kedai", { idempotencyKey: randomUUID(), storeId, tableId: null, modeId: MODE_A, serviceMode: "TAKEAWAY", lines: [line], customerName: "", customerPhone: "", expectedGrandTotal: 6_000 });
    await requestQuote("kedai", "TAKEAWAY", [line], { storeId, tableId: null, modeId: MODE_A });
    await requestQuote("kedai", "TAKEAWAY", [line], { storeId, tableId: null, modeId: null });
    expect(sent.map((b) => b.modeId)).toEqual([MODE_A, MODE_A, null]);
  });

  it("tells the guest the mode changed and what to do, in both languages", () => {
    expect(getOrderingCopy("id").orderError.mode_changed).toBe("Cara pesananmu berganti di tab lain. Muat ulang halaman, lalu periksa keranjang sebelum mengirim.");
    expect(getOrderingCopy("en").orderError.mode_changed).toBe("Your order's mode changed in another tab. Reload the page, then check your cart before sending.");
  });
});

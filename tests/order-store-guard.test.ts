import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { getOrderingCopy } from "@/lib/ordering/copy";
import { requestQuote, sendOrder } from "@/lib/ordering/guest-order";
import { checkCartStore, GuestOrderError, parseGuestOrderInput, parseGuestQuoteInput } from "@/server/order/place";
import type { CartLine } from "@/types/ordering";

/*
 * A cart is sent with the store it was filled at (#417): another tab switching store, or the store being
 * switched off and the page falling back to another, used to send store A's cart to store B, because the
 * order said nothing about its store and the server took the store from the cookie.
 */

const STORE_A = randomUUID();
const STORE_B = randomUUID();
const line: CartLine = {
  id: "line-1",
  menuItemId: randomUUID(),
  menuItemName: "Es Teh Manis",
  quantity: 1,
  basePriceRupiah: 6_000,
  selectedModifierOptions: [],
  note: "",
} as unknown as CartLine;

const body = (extra: Record<string, unknown> = {}) => ({
  idempotencyKey: randomUUID(),
  channel: "takeaway",
  items: [{ dishId: randomUUID(), qty: 1, options: [] }],
  expectedGrandTotal: 6_000,
  ...extra,
});

describe("the cart's store on the way to the server", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("puts the page's store in the order and in the quote", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ order: {}, quote: {} }), { status: 200 });
    });
    await sendOrder("kedai", { idempotencyKey: randomUUID(), storeId: STORE_A, tableId: null, modeId: null, serviceMode: "TAKEAWAY", lines: [line], customerName: "", customerPhone: "", expectedGrandTotal: 6_000 });
    await requestQuote("kedai", "TAKEAWAY", [line], { storeId: STORE_A });
    expect(sent.map((b) => b.storeId)).toEqual([STORE_A, STORE_A]);
  });

  it("reads the store from the order and the quote, and refuses one that is not an id", () => {
    expect(parseGuestOrderInput(body({ storeId: STORE_A })).storeId).toBe(STORE_A);
    expect(parseGuestQuoteInput(body({ storeId: STORE_A })).storeId).toBe(STORE_A);
    // A page loaded before #417 sends none; the server then has only the cookie, as before.
    expect(parseGuestOrderInput(body()).storeId).toBeNull();
    expect(() => parseGuestOrderInput(body({ storeId: "TBT" }))).toThrow(GuestOrderError);
  });
});

describe("a cart from another store", () => {
  it("is refused with its own code, and a cart from this store passes", () => {
    expect(() => checkCartStore(STORE_A, STORE_A)).not.toThrow();
    expect(() => checkCartStore(STORE_A, null)).not.toThrow();
    let error: unknown;
    try {
      checkCartStore(STORE_B, STORE_A);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(GuestOrderError);
    expect((error as GuestOrderError).code).toBe("store_changed");
  });

  it("tells the guest the store changed and what to do, in both languages", () => {
    expect(getOrderingCopy("id").orderError.store_changed).toBe("Cabang pesananmu berganti di tab lain. Muat ulang halaman, lalu periksa keranjang sebelum mengirim.");
    expect(getOrderingCopy("en").orderError.store_changed).toBe("Your order's branch changed in another tab. Reload the page, then check your cart before sending.");
  });
});

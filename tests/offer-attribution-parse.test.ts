import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { parseGuestOrderInput } = await import("@/server/order/place");
const { acceptedOffers, clearKakServiChat, markKakServiChat, offerKey, usedKakServi, writeOffers } = await import("@/lib/ordering/offer-memory");

const body = (extra: Record<string, unknown>) => ({
  idempotencyKey: randomUUID(),
  channel: "takeaway",
  items: [{ dishId: randomUUID(), qty: 1, note: null, options: [] }],
  expectedGrandTotal: 25_000,
  ...extra,
});

describe("offers sent with an order (ORD2-18b-2)", () => {
  it("keeps only well-formed ids, at most five, and none when the field is missing or not a list", () => {
    const ids = Array.from({ length: 7 }, () => randomUUID());
    expect(parseGuestOrderInput(body({ offerImpressionIds: [...ids, "x", 5] })).offerImpressionIds).toEqual(ids.slice(0, 5));
    expect(parseGuestOrderInput(body({})).offerImpressionIds).toEqual([]);
    expect(parseGuestOrderInput(body({ offerImpressionIds: "nope" })).offerImpressionIds).toEqual([]);
  });

  it("remembers accepted offers per tenant in the tab, newest five", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", { sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
    writeOffers(offerKey("nostro-cafe", "accepted"), ["a", "b", "c", "d", "e", "f"]);
    expect(acceptedOffers("nostro-cafe")).toEqual(["b", "c", "d", "e", "f"]);
    expect(acceptedOffers("other-cafe")).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("takes the Kak Servi label only when it is exactly true (ROB-10)", () => {
    expect(parseGuestOrderInput(body({ viaRobot: true })).viaRobot).toBe(true);
    for (const value of [undefined, false, "true", 1, null]) expect(parseGuestOrderInput(body({ viaRobot: value })).viaRobot).toBe(false);
  });

  it("remembers per tenant that the chat was used, and reads false without storage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", { sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } });
    expect(usedKakServi("nostro-cafe")).toBe(false);
    markKakServiChat("nostro-cafe");
    expect(usedKakServi("nostro-cafe")).toBe(true);
    expect(usedKakServi("other-cafe")).toBe(false);
    clearKakServiChat("nostro-cafe");
    expect(usedKakServi("nostro-cafe")).toBe(false);
    vi.stubGlobal("window", { sessionStorage: { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } } });
    expect(usedKakServi("nostro-cafe")).toBe(false);
    expect(() => clearKakServiChat("nostro-cafe")).not.toThrow();
    expect(() => markKakServiChat("nostro-cafe")).not.toThrow();
    vi.unstubAllGlobals();
  });
});

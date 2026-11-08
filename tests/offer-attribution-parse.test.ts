import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { parseGuestOrderInput } = await import("@/server/order/place");
const { acceptedOffers, offerKey, writeOffers } = await import("@/lib/ordering/offer-memory");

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
});

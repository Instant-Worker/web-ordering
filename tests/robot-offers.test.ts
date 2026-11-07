import { describe, expect, it } from "vitest";
import type { Catalog, CatalogDish } from "@/server/counter/catalog";
import { chooseOffer, declinesMore, offerText, OFFERS_PER_CONVERSATION, type OfferCandidate, type OfferContext, type OfferWay } from "@/server/robot/offers";

const dish = (id: string, over: Partial<CatalogDish> = {}): CatalogDish =>
  ({ id, name: `Menu ${id}`, kind: "item", basePrice: 10_000, isActive: true, notSoldHere: false, trackStock: false, autoSoldOut: false, qtyOnHand: null, openPrice: null, channelPrices: new Map(), ...over }) as CatalogDish;
const catalog = (dishes: CatalogDish[]) => ({ dishes: new Map(dishes.map((d) => [d.id, d])) }) as unknown as Catalog;
const cand = (dishId: string, over: Partial<OfferCandidate> = {}): OfferCandidate => ({ dishId, way: "complement", rank: 1, ...over });
const ctx = (over: Partial<OfferContext> = {}): OfferContext => ({
  catalog: catalog([dish("a"), dish("b"), dish("c")]),
  channel: "web",
  cartDishIds: new Set(),
  shown: [],
  offeredThisTurn: false,
  closed: false,
  page: "chat",
  promoAllowed: false,
  enabledWays: new Set<OfferWay>(["complement", "together"]),
  onSchedule: () => true,
  ...over,
});

describe("chooseOffer hard rules (ADR-107)", () => {
  it("offers the best-ranked candidate, with the price from the database", () => {
    const c = catalog([dish("a", { basePrice: 12_000, channelPrices: new Map([["web", { price: 15_000, isAvailable: true }]]) }), dish("b")]);
    expect(chooseOffer([cand("b", { rank: 2 }), cand("a", { rank: 1 })], ctx({ catalog: c }))).toEqual({ dishId: "a", way: "complement", name: "Menu a", price: 15_000 });
  });

  it("returns at most one offer, and none when one was already made this turn", () => {
    expect(chooseOffer([cand("a"), cand("b")], ctx())).not.toBeInstanceOf(Array);
    expect(chooseOffer([cand("a")], ctx({ offeredThisTurn: true }))).toBeNull();
  });

  it("stops at two per conversation and never repeats a shown dish", () => {
    expect(OFFERS_PER_CONVERSATION).toBe(2);
    expect(chooseOffer([cand("c")], ctx({ shown: ["a", "b"] }))).toBeNull();
    expect(chooseOffer([cand("a"), cand("b", { rank: 2 })], ctx({ shown: ["a"] }))?.dishId).toBe("b");
    expect(chooseOffer([cand("a")], ctx({ shown: ["a"] }))).toBeNull();
  });

  it("makes none after a no, and none on the checkout page", () => {
    expect(chooseOffer([cand("a")], ctx({ closed: true }))).toBeNull();
    expect(chooseOffer([cand("a")], ctx({ page: "checkout" }))).toBeNull();
  });

  it("never offers a dish that is sold out, off the store, inactive, off the channel, off schedule, open-price, a modifier, unknown, or already in the cart", () => {
    const c = catalog([
      dish("out", { trackStock: true, autoSoldOut: true, qtyOnHand: 0 }),
      dish("off", { notSoldHere: true }),
      dish("inactive", { isActive: false }),
      dish("nochannel", { channelPrices: new Map([["web", { price: null, isAvailable: false }]]) }),
      dish("late"),
      dish("open", { openPrice: { min: 1, max: 2 } }),
      dish("mod", { kind: "modifier" }),
      dish("incart"),
      dish("ok"),
    ]);
    const ids = ["out", "off", "inactive", "nochannel", "late", "open", "mod", "ghost", "incart"];
    const offer = chooseOffer([...ids.map((id) => cand(id)), cand("ok", { rank: 9 })], ctx({ catalog: c, onSchedule: (id) => id !== "late", cartDishIds: new Set(["incart"]) }));
    expect(offer?.dishId).toBe("ok");
    expect(chooseOffer(ids.map((id) => cand(id)), ctx({ catalog: c, onSchedule: (id) => id !== "late", cartDishIds: new Set(["incart"]) }))).toBeNull();
  });

  it("lets the model pick only among the candidates, and falls back to the best rank", () => {
    const cs = [cand("a", { rank: 1 }), cand("b", { rank: 2 })];
    expect(chooseOffer(cs, ctx({ pick: "b" }))?.dishId).toBe("b");
    expect(chooseOffer(cs, ctx({ pick: "c" }))?.dishId).toBe("a");
    expect(chooseOffer(cs, ctx({ pick: "ghost" }))?.dishId).toBe("a");
  });

  it("does not let a pick revive a dish the rules removed", () => {
    expect(chooseOffer([cand("a")], ctx({ pick: "a", closed: true }))).toBeNull();
    expect(chooseOffer([cand("a"), cand("b", { rank: 2 })], ctx({ pick: "a", cartDishIds: new Set(["a"]) }))?.dishId).toBe("b");
  });

  it("offers a way only when the merchant switched it on", () => {
    expect(chooseOffer([cand("a", { way: "upsize" })], ctx())).toBeNull();
    expect(chooseOffer([cand("a", { way: "upsize" })], ctx({ enabledWays: new Set<OfferWay>(["upsize"]) }))?.way).toBe("upsize");
  });

  it("offers a promo only with consent", () => {
    expect(chooseOffer([cand("a", { promo: true })], ctx())).toBeNull();
    expect(chooseOffer([cand("a", { promo: true })], ctx({ promoAllowed: true }))?.dishId).toBe("a");
  });
});

describe("declinesMore", () => {
  it("reads a whole short refusal", () => {
    for (const text of ["Tidak", "itu saja kak", "Udah, makasih!", "gak usah deh", "No thanks", "cukup"]) expect(declinesMore(text)).toBe(true);
  });
  it("does not read an order or a note as a refusal", () => {
    for (const text of ["tidak pakai gula", "satu kopi susu", "sudah bayar belum", ""]) expect(declinesMore(text)).toBe(false);
  });
});

describe("offerText", () => {
  it("carries only the name and the price, in each tone", () => {
    expect(offerText("santai", { name: "Kentang", price: 18_000 })).toContain("Kentang (Rp18.000)");
    expect(offerText("formal", { name: "Kentang", price: 18_000 })).toContain("Kentang (Rp18.000)");
    expect(offerText("english", { name: "Kentang", price: 18_000 })).toContain("Kentang (Rp18.000)");
  });
});

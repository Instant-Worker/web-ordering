import { describe, expect, it } from "vitest";
import type { Catalog, CatalogDish } from "@/server/counter/catalog";
import { chooseOffer, complementCandidates, contextCandidates, enabledWays, offerText, OFFERS_PER_CONVERSATION, togetherCandidates, type OfferCandidate, type OfferContext, type OfferWay } from "@/server/robot/offers";

const dish = (id: string, over: Partial<CatalogDish> = {}): CatalogDish =>
  ({ id, name: `Menu ${id}`, kind: "item", basePrice: 10_000, isActive: true, notSoldHere: false, trackStock: false, autoSoldOut: false, qtyOnHand: null, openPrice: null, channelPrices: new Map(), categoryIds: [], ...over }) as CatalogDish;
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
  excludedCategoryIds: new Set<string>(),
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

  it("never offers a dish in a category the merchant excluded, even when it is also in another category", () => {
    const c = catalog([dish("a", { categoryIds: ["snack"] }), dish("b", { categoryIds: ["snack", "drink"] }), dish("c", { categoryIds: ["drink"] })]);
    expect(chooseOffer([cand("a"), cand("b", { rank: 2 }), cand("c", { rank: 3 })], ctx({ catalog: c, excludedCategoryIds: new Set(["snack"]) }))?.dishId).toBe("c");
    expect(chooseOffer([cand("a"), cand("b", { rank: 2 })], ctx({ catalog: c, excludedCategoryIds: new Set(["snack"]) }))).toBeNull();
  });
});

describe("enabledWays", () => {
  it("runs nothing at off, two ways at soft, three at active, less the switched-off and the not-fit ways", () => {
    expect([...enabledWays("off", [], [])]).toEqual([]);
    expect([...enabledWays("soft", [], [])]).toEqual(["complement", "together"]);
    expect([...enabledWays("active", [], [])]).toEqual(["complement", "together", "context"]);
    expect([...enabledWays("active", ["together"], ["context"])]).toEqual(["complement"]);
  });
  it("never turns on a way that is not built yet", () => {
    expect(enabledWays("active", [], []).has("upsize")).toBe(false);
  });
});

describe("candidates", () => {
  const cat = {
    categories: [
      { id: "food", name: "Makanan", sortOrder: 1, dishIds: ["f1"] },
      { id: "drink", name: "Minuman", sortOrder: 2, dishIds: ["d1", "d2"] },
    ],
    dishes: new Map([["f1", dish("f1", { categoryIds: ["food"] })], ["d1", dish("d1", { categoryIds: ["drink"] })], ["d2", dish("d2", { categoryIds: ["drink"] })]]),
  };
  const rules = [{ whenCategoryId: "food", suggestCategoryIds: ["drink"] }];

  it("suggests a rule's categories when the cart has its category and none of the suggested yet", () => {
    expect(complementCandidates(rules, cat, new Set(["f1"])).map((c) => c.dishId)).toEqual(["d1", "d2"]);
    expect(complementCandidates(rules, cat, new Set(["f1", "d2"]))).toEqual([]);
    expect(complementCandidates(rules, cat, new Set(["d1"]))).toEqual([]);
  });

  it("ranks the merchant's rules before what the orders show, and those before the hour", () => {
    const all = [...contextCandidates(["x"]), ...togetherCandidates(["y"]), ...complementCandidates(rules, cat, new Set(["f1"]))].sort((a, b) => a.rank - b.rank);
    expect(all.map((c) => c.way)).toEqual(["complement", "complement", "together", "context"]);
  });
});

describe("offerText", () => {
  it("carries only the name and the price, in each tone", () => {
    expect(offerText("santai", { name: "Kentang", price: 18_000 })).toContain("Kentang (Rp18.000)");
    expect(offerText("formal", { name: "Kentang", price: 18_000 })).toContain("Kentang (Rp18.000)");
    expect(offerText("english", { name: "Kentang", price: 18_000 })).toContain("Kentang (Rp18.000)");
  });
});

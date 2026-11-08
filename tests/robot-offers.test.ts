import { describe, expect, it } from "vitest";
import { getCartLineUnitPrice } from "@/lib/ordering/cart";
import { offerLines, shownKey } from "@/lib/ordering/kak-servi-offer";
import type { CartLine, SelectedModifierOption } from "@/types/ordering";
import type { Catalog, CatalogDish } from "@/server/counter/catalog";
import { bundleCandidates, cartSubtotal, chooseOffer, hasRepeatedPick, lineUnitPrice, complementCandidates, contextCandidates, enabledWays, favouriteCandidates, newDishCandidates, offerText, waOfferText, OFFERS_PER_CONVERSATION, portionCandidates, questionCandidates, thresholdCandidates, togetherCandidates, upsizeCandidates, type OfferCandidate, type OfferContext, type OfferWay } from "@/server/robot/offers";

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
    expect([...enabledWays("active", [], [])]).toEqual(["complement", "together", "context", "bundle", "upsize", "threshold", "headcount", "favourite", "newdish"]);
    expect([...enabledWays("active", ["together", "bundle", "upsize", "threshold", "headcount", "favourite", "newdish"], ["context"])]).toEqual(["complement"]);
  });
  it("runs bundle, upsize, threshold, headcount, favourite and newdish only at the active level", () => {
    for (const way of ["bundle", "upsize", "threshold", "headcount", "favourite", "newdish"] as const) {
      expect(enabledWays("soft", [], []).has(way)).toBe(false);
      expect(enabledWays("active", [], []).has(way)).toBe(true);
      expect(enabledWays("active", [way], []).has(way)).toBe(false);
    }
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

/* ROB-05c, 05d, 05e: size step, threshold nudge, headcount question and its portions. */
const STORE = "s1";
/** A coffee with a required «Ukuran» group (regular, large, jumbo), a tea with an optional group, and the option dishes. */
function sizeMenu(over: { groupName?: string; minSelect?: number; maxSelect?: number; largeActive?: boolean; jumboActive?: boolean; largeDelta?: number; overrides?: { storeId: string | null; channel: string | null; priceDelta: number }[] } = {}) {
  const dishes = new Map<string, CatalogDish>(
    [
      dish("coffee", { basePrice: 20_000, categoryIds: ["drink"] }),
      dish("cake", { basePrice: 30_000, categoryIds: ["pastry"] }),
      dish("reg", { kind: "modifier", basePrice: 0 }),
      dish("lrg", { kind: "modifier", basePrice: 0, isActive: over.largeActive ?? true }),
      dish("jmb", { kind: "modifier", basePrice: 0, isActive: over.jumboActive ?? true }),
    ].map((d) => [d.id, d]),
  );
  const group = { id: "g1", parentDishId: "coffee", name: over.groupName ?? "Ukuran", minSelect: over.minSelect ?? 1, maxSelect: over.maxSelect ?? 1, sortOrder: 0, optionIds: ["o-reg", "o-lrg", "o-jmb"] };
  const opt = (id: string, childDishId: string, priceDelta: number, overrides: { storeId: string | null; channel: string | null; priceDelta: number }[] = []) => [id, { id, groupId: "g1", childDishId, priceDelta, isDefault: false, maxQty: 1, sortOrder: 0, overrides }] as const;
  return {
    storeId: STORE,
    dishes,
    groups: new Map([["g1", group]]),
    groupsByDish: new Map([["coffee", [group]]]),
    options: new Map([opt("o-reg", "reg", 0), opt("o-lrg", "lrg", over.largeDelta ?? 6_000, over.overrides), opt("o-jmb", "jmb", 12_000)]),
    categories: [],
  } as unknown as Catalog;
}
const pick = (id: string, parents: string[] = [], qty = 1) => ({ id, parents, qty });
const coffeeLine = (option: string, quantity = 1) => ({ dishId: "coffee", options: [pick(option)], quantity });

describe("upsizeCandidates (ROB-05c)", () => {
  it("offers the next step up with the difference per item from the catalog", () => {
    const [c] = upsizeCandidates(sizeMenu(), [coffeeLine("o-reg")], "web");
    expect(c).toMatchObject({ dishId: "coffee", way: "upsize", price: 6_000, detail: { kind: "upsize", groupId: "g1", fromOptionId: "o-reg", optionId: "o-lrg", optionName: "Menu lrg" } });
    expect(upsizeCandidates(sizeMenu(), [coffeeLine("o-lrg")], "web")[0]).toMatchObject({ price: 6_000, detail: { optionId: "o-jmb" } });
  });

  it("reads the store and channel price of the step, not the browser's", () => {
    const menu = sizeMenu({ overrides: [{ storeId: STORE, channel: "web", priceDelta: 9_000 }, { storeId: "other", channel: null, priceDelta: 1 }] });
    expect(upsizeCandidates(menu, [coffeeLine("o-reg")], "web")[0]?.price).toBe(9_000);
    expect(upsizeCandidates(menu, [coffeeLine("o-reg")], "dine_in")[0]?.price).toBe(6_000);
  });

  it("makes none from the top step, a group that is not a size or level, an optional or multiple choice, or no pick", () => {
    expect(upsizeCandidates(sizeMenu(), [coffeeLine("o-jmb")], "web")).toEqual([]);
    expect(upsizeCandidates(sizeMenu({ groupName: "Topping" }), [coffeeLine("o-reg")], "web")).toEqual([]);
    expect(upsizeCandidates(sizeMenu({ minSelect: 0 }), [coffeeLine("o-reg")], "web")).toEqual([]);
    expect(upsizeCandidates(sizeMenu({ maxSelect: 2 }), [coffeeLine("o-reg")], "web")).toEqual([]);
    expect(upsizeCandidates(sizeMenu(), [{ dishId: "coffee", options: [], quantity: 1 }], "web")).toEqual([]);
    expect(upsizeCandidates(sizeMenu(), [{ dishId: "cake", options: [pick("o-reg")], quantity: 1 }], "web")).toEqual([]);
  });

  it("names a level group too, and skips a step with no higher price or one that cannot be sold", () => {
    expect(upsizeCandidates(sizeMenu({ groupName: "Level" }), [coffeeLine("o-reg")], "web")).toHaveLength(1);
    expect(upsizeCandidates(sizeMenu({ largeDelta: 0 }), [coffeeLine("o-reg")], "web")[0]?.detail).toMatchObject({ optionId: "o-jmb" });
    expect(upsizeCandidates(sizeMenu({ largeActive: false }), [coffeeLine("o-reg")], "web")[0]?.detail).toMatchObject({ optionId: "o-jmb" });
    expect(upsizeCandidates(sizeMenu({ largeActive: false, jumboActive: false }), [coffeeLine("o-reg")], "web")).toEqual([]);
  });

  it("ranks the newest line first", () => {
    const menu = sizeMenu();
    const [first, second] = upsizeCandidates(menu, [coffeeLine("o-reg"), coffeeLine("o-lrg")], "web").sort((a, b) => a.rank - b.rank);
    expect(first?.detail).toMatchObject({ fromOptionId: "o-lrg" });
    expect(second?.detail).toMatchObject({ fromOptionId: "o-reg" });
  });
});

describe("chooseOffer with the new ways", () => {
  const menu = sizeMenu();
  const base = (over: Partial<OfferContext> = {}) =>
    ctx({ catalog: menu, channel: "web", cartDishIds: new Set(["coffee"]), enabledWays: new Set<OfferWay>(["upsize", "threshold", "headcount", "complement"]), ...over });
  const up = () => upsizeCandidates(menu, [coffeeLine("o-reg")], "web");

  it("offers the size step for a dish in the cart, with the server's difference and no dish added", () => {
    expect(chooseOffer(up(), base())).toMatchObject({ dishId: "coffee", way: "upsize", price: 6_000, detail: { kind: "upsize", optionId: "o-lrg" } });
  });

  it("offers it only when the merchant switched the way on, and never for a dish that is not in the cart", () => {
    expect(chooseOffer(up(), base({ enabledWays: new Set<OfferWay>(["complement"]) }))).toBeNull();
    expect(chooseOffer(up(), base({ cartDishIds: new Set() }))).toBeNull();
  });

  it("makes none for a dish in an excluded category, a dish that is sold out or off schedule, or a step that went off sale", () => {
    expect(chooseOffer(up(), base({ excludedCategoryIds: new Set(["drink"]) }))).toBeNull();
    expect(chooseOffer(up(), base({ onSchedule: () => false }))).toBeNull();
    const soldOut = sizeMenu();
    soldOut.dishes.set("coffee", dish("coffee", { basePrice: 20_000, categoryIds: ["drink"], trackStock: true, autoSoldOut: true, qtyOnHand: 0 }));
    expect(chooseOffer(upsizeCandidates(soldOut, [coffeeLine("o-reg")], "web"), base({ catalog: soldOut }))).toBeNull();
    const stale = up();
    menu.dishes.set("lrg", dish("lrg", { kind: "modifier", basePrice: 0, isActive: false }));
    expect(chooseOffer(stale, base())).toBeNull();
    menu.dishes.set("lrg", dish("lrg", { kind: "modifier", basePrice: 0 }));
  });

  it("counts a size step, a threshold nudge and a dish in the cap of two, one per turn, and never after a no", () => {
    const nudge = thresholdCandidates({ rupiah: 100_000, reward: "gratis es teh" }, 80_000);
    expect(chooseOffer(nudge, base({ shown: ["x", "y"] }))).toBeNull();
    expect(chooseOffer(up(), base({ shown: ["x", "y"] }))).toBeNull();
    expect(chooseOffer(up(), base({ shown: ["x"] }))?.way).toBe("upsize");
    expect(chooseOffer(up(), base({ offeredThisTurn: true }))).toBeNull();
    expect(chooseOffer(up(), base({ closed: true }))).toBeNull();
    expect(chooseOffer(up(), base({ page: "checkout" }))).toBeNull();
    // The step is shown once: the dish is then in the shown list.
    expect(chooseOffer(up(), base({ shown: [shownKey("upsize", "coffee")] }))).toBeNull();
  });

  it("shows a threshold nudge once per conversation, with no dish", () => {
    const nudge = thresholdCandidates({ rupiah: 100_000, reward: "gratis es teh" }, 80_000);
    expect(chooseOffer(nudge, base())).toEqual({ dishId: null, way: "threshold", name: "", price: 20_000, detail: { kind: "threshold", reward: "gratis es teh" } });
    expect(chooseOffer(nudge, base({ shown: ["threshold"] }))).toBeNull();
  });

  it("asks the question once, ahead of nothing else, and outside the cap of two", () => {
    expect(chooseOffer(questionCandidates(), base())).toMatchObject({ dishId: null, way: "headcount", price: 0, detail: { kind: "question" } });
    expect(chooseOffer(questionCandidates(), base({ shown: ["x", "y"] }))?.detail?.kind).toBe("question");
    expect(chooseOffer(questionCandidates(), base({ questionAsked: true }))).toBeNull();
    expect(chooseOffer(questionCandidates(), base({ closed: true }))).toBeNull();
    expect(chooseOffer(questionCandidates(), base({ page: "checkout" }))).toBeNull();
    expect(chooseOffer(questionCandidates(), base({ enabledWays: new Set<OfferWay>(["upsize"]) }))).toBeNull();
  });

  it("puts the merchant's pairing and the size step before the threshold and the question", () => {
    const all = [...questionCandidates(), ...thresholdCandidates({ rupiah: 100_000, reward: "r" }, 80_000), ...up(), ...contextCandidates(["cake"])].sort((a, b) => a.rank - b.rank);
    expect(all.map((c) => c.way)).toEqual(["upsize", "context", "threshold", "headcount"]);
  });
});

describe("thresholdCandidates (ROB-05d)", () => {
  const set = { rupiah: 100_000, reward: "gratis es teh" };
  it("exists only when the merchant set both an amount and a reward", () => {
    expect(thresholdCandidates(null, 90_000)).toEqual([]);
    expect(thresholdCandidates({ rupiah: 100_000, reward: "" }, 90_000)).toEqual([]);
    expect(thresholdCandidates({ rupiah: 0, reward: "x" }, 0)).toEqual([]);
  });
  it("shows when the gap is under 30 percent of the threshold and the cart has not passed it", () => {
    expect(thresholdCandidates(set, 71_000)[0]).toMatchObject({ way: "threshold", price: 29_000 });
    expect(thresholdCandidates(set, 70_000)).toEqual([]);
    expect(thresholdCandidates(set, 40_000)).toEqual([]);
    expect(thresholdCandidates(set, 100_000)).toEqual([]);
    expect(thresholdCandidates(set, 130_000)).toEqual([]);
    expect(thresholdCandidates(set, 0)).toEqual([]);
  });
});

describe("cartSubtotal", () => {
  it("prices the cart from the catalog: the dish, the first-level options picked, the quantity; unknown ids count for nothing", () => {
    const menu = sizeMenu();
    expect(cartSubtotal(menu, [coffeeLine("o-lrg", 2), { dishId: "cake", options: [], quantity: 1 }, { dishId: "ghost", options: [], quantity: 5 }, coffeeLine("ghost")], "web")).toBe(2 * 26_000 + 30_000 + 20_000);
  });
});

describe("portionCandidates (ROB-05e)", () => {
  const menu = sizeMenu();
  it("proposes the portions the cart lacks on the newest line, priced from the catalog", () => {
    expect(portionCandidates(menu, [{ dishId: "cake", options: [], quantity: 1 }], 3, "web")[0]).toMatchObject({ dishId: "cake", way: "headcount", price: 60_000, detail: { kind: "portion", people: 3, addQuantity: 2 } });
    expect(portionCandidates(menu, [coffeeLine("o-lrg")], 2, "web")[0]).toMatchObject({ price: 26_000, detail: { addQuantity: 1 } });
  });
  it("proposes nothing when each person already has a portion, and at most four more", () => {
    expect(portionCandidates(menu, [coffeeLine("o-reg", 2)], 2, "web")).toEqual([]);
    expect(portionCandidates(menu, [coffeeLine("o-reg", 2)], 1, "web")).toEqual([]);
    expect(portionCandidates(menu, [], 3, "web")).toEqual([]);
    expect(portionCandidates(menu, [{ dishId: "cake", options: [], quantity: 1 }], 5, "web")[0]?.detail).toMatchObject({ addQuantity: 4 });
    expect(portionCandidates(menu, [{ dishId: "cake", options: [], quantity: 98 }], 5, "web")).toEqual([]);
  });
  it("is offered through the hard rules: under the cap, a sellable dish already in the cart, and not for an excluded category", () => {
    const c = portionCandidates(menu, [coffeeLine("o-reg")], 3, "web");
    const open = ctx({ catalog: menu, channel: "web", cartDishIds: new Set(["coffee"]), enabledWays: new Set<OfferWay>(["headcount"]) });
    expect(chooseOffer(c, open)).toMatchObject({ dishId: "coffee", way: "headcount", price: 40_000, detail: { kind: "portion", addQuantity: 2 } });
    expect(chooseOffer(c, { ...open, shown: ["x", "y"] })).toBeNull();
    expect(chooseOffer(c, { ...open, excludedCategoryIds: new Set(["drink"]) })).toBeNull();
    expect(chooseOffer(c, { ...open, cartDishIds: new Set() })).toBeNull();
  });
});

describe("favourite and newdish candidates and texts (ROB-05f)", () => {
  it("ranks the guest's favourites ahead of the new dishes, and both after a package and a size step but ahead of what the store's orders show", () => {
    const [f1, f2] = favouriteCandidates(["a", "b"]);
    const [n1] = newDishCandidates(["c"]);
    expect([f1, f2, n1].map((c) => [c.dishId, c.way])).toEqual([["a", "favourite"], ["b", "favourite"], ["c", "newdish"]]);
    expect(f1!.rank).toBeLessThan(f2!.rank);
    expect(f2!.rank).toBeLessThan(n1!.rank);
    expect(f1!.rank).toBeGreaterThan(5_000);
    expect(n1!.rank).toBeLessThan(togetherCandidates(["x"])[0]!.rank);
    expect(favouriteCandidates([])).toEqual([]);
  });

  it("is offered like a dish: not when it is in the cart, shown before, sold out or not enabled", () => {
    const on = ctx({ enabledWays: new Set<OfferWay>(["favourite", "newdish"]) });
    expect(chooseOffer(favouriteCandidates(["a"]), on)).toEqual({ dishId: "a", way: "favourite", name: "Menu a", price: 10_000 });
    expect(chooseOffer(newDishCandidates(["a"]), on)?.way).toBe("newdish");
    expect(chooseOffer(favouriteCandidates(["a"]), { ...on, cartDishIds: new Set(["a"]) })).toBeNull();
    expect(chooseOffer(favouriteCandidates(["a"]), { ...on, shown: ["a"] })).toBeNull();
    expect(chooseOffer(favouriteCandidates(["a"]), { ...on, catalog: catalog([dish("a", { isActive: false })]) })).toBeNull();
    expect(chooseOffer(favouriteCandidates(["a"]), { ...on, onSchedule: () => false })).toBeNull();
    expect(chooseOffer(favouriteCandidates(["a"]), { ...on, enabledWays: new Set<OfferWay>(["newdish"]) })).toBeNull();
    expect(chooseOffer(newDishCandidates(["a"]), { ...on, shown: ["x", "y"] })).toBeNull();
  });

  it("is a fixed template per tone with only the name and the price, and says nothing about taste, ingredients or how often", () => {
    const fav = { way: "favourite", name: "Americano", price: 25_000 } as const;
    const fresh = { way: "newdish", name: "Croissant", price: 27_000 } as const;
    expect(offerText("santai", fav)).toBe("Kakak sering pesan Americano (Rp25.000). Tambah lagi, Kak? Kalau tidak, lanjut saja.");
    expect(offerText("formal", fav)).toBe("Anda sering memesan Americano (Rp25.000). Apakah ingin menambahkannya? Jika tidak, abaikan saja.");
    expect(offerText("english", fav)).toBe("You often order Americano (Rp25.000). Add it? If not, just carry on.");
    expect(offerText("santai", fresh)).toBe("Ada menu baru: Croissant (Rp27.000). Mau coba, Kak? Kalau tidak, lanjut saja.");
    expect(offerText("formal", fresh)).toBe("Menu baru: Croissant (Rp27.000). Apakah Anda ingin mencobanya? Jika tidak, abaikan saja.");
    expect(offerText("english", fresh)).toBe("New on the menu: Croissant (Rp27.000). Want to try it? If not, just carry on.");
    expect(waOfferText("santai", fav)).toBe("Kakak sering pesan Americano (Rp25.000). Tambah lagi, Kak? Balas *YA* kalau mau, atau *TIDAK*.");
    expect(waOfferText("english", fresh)).toBe("New on the menu: Croissant (Rp27.000). Want to try it? Reply *YA* if you want it, or *TIDAK*.");
  });
});

describe("offerText for the new ways", () => {
  const upsize = { name: "Kopi Susu", price: 6_000, detail: { kind: "upsize", groupId: "g", fromOptionId: "a", optionId: "b", optionName: "Large", optionDishId: "d" } } as const;
  const nudge = { name: "", price: 12_000, detail: { kind: "threshold", reward: "gratis es teh" } } as const;
  const portion = { name: "Kopi Susu", price: 40_000, detail: { kind: "portion", people: 3, addQuantity: 2 } } as const;
  const question = { name: "", price: 0, detail: { kind: "question" } } as const;

  it("is a fixed template per tone, with only the name, the option name, the rupiah and the merchant's reward", () => {
    expect(offerText("santai", upsize)).toBe("Naik ke Large untuk Kopi Susu, Kak? Selisihnya Rp6.000 per item. Kalau tidak, lanjut saja.");
    expect(offerText("formal", upsize)).toBe("Apakah Anda ingin menaikkan Kopi Susu ke Large? Selisihnya Rp6.000 per item. Jika tidak, abaikan saja.");
    expect(offerText("english", upsize)).toBe("Go up to Large for Kopi Susu? It is Rp6.000 more per item. If not, just carry on.");
    expect(offerText("santai", nudge)).toBe("Tambah Rp12.000 lagi, dapat gratis es teh, Kak. Kalau tidak, lanjut saja.");
    expect(offerText("formal", nudge)).toBe("Tambahkan Rp12.000 lagi untuk mendapatkan gratis es teh. Jika tidak, abaikan saja.");
    expect(offerText("english", nudge)).toBe("Add Rp12.000 more to get gratis es teh. If not, just carry on.");
    expect(offerText("santai", portion)).toBe("Untuk 3 orang, tambah 2 Kopi Susu lagi (Rp40.000), Kak? Kalau tidak, lanjut saja.");
    expect(offerText("formal", portion)).toContain("Untuk 3 orang, apakah Anda ingin menambah 2 Kopi Susu lagi (Rp40.000)?");
    expect(offerText("english", portion)).toBe("For 3 people, add 2 more Kopi Susu (Rp40.000)? If not, just carry on.");
    expect(offerText("santai", question)).toBe("Untuk berapa orang?");
    expect(offerText("formal", question)).toBe("Untuk berapa orang?");
    expect(offerText("english", question)).toBe("How many people is this for?");
  });

  it("never says «toko» in any tone", () => {
    for (const tone of ["santai", "formal", "english"] as const) for (const offer of [upsize, nudge, portion, question]) expect(offerText(tone, offer).toLowerCase()).not.toContain("toko");
  });
});

describe("line price: the server and the page use one rule (regression)", () => {
  const optionOf = (id: string, priceDelta: number) => [id, { id, groupId: "g", childDishId: "x", priceDelta, isDefault: false, maxQty: 3, sortOrder: 0, overrides: [] }] as const;
  const menu = { storeId: STORE, dishes: new Map([["d", dish("d", { basePrice: 20_000 })]]), groups: new Map(), options: new Map([optionOf("o1", 3_000), optionOf("o2", 2_000)]) } as unknown as Catalog;
  const sel = (id: string, priceDeltaRupiah: number, extra: Partial<SelectedModifierOption> = {}): SelectedModifierOption => ({ modifierGroupId: "g", modifierGroupName: "G", modifierOptionId: id, modifierOptionName: id, priceDeltaRupiah, ...extra });
  const cartLine = (selected: SelectedModifierOption[]): CartLine => ({ id: "l", tenantId: "t", menuSnapshotId: "m", menuItemId: "d", menuItemName: "D", basePriceRupiah: 20_000, quantity: 1, selectedModifierOptions: selected, note: "" });
  const both = (selected: SelectedModifierOption[]) => [lineUnitPrice(menu, offerLines([cartLine(selected)])[0]! as never, "web"), getCartLineUnitPrice(cartLine(selected))];

  it("prices a nested option: 20.000 + 3.000 + 2.000 = 25.000 on both sides", () => {
    expect(both([sel("o1", 3_000), sel("o2", 2_000, { parentOptionIds: ["o1"] })])).toEqual([25_000, 25_000]);
  });

  it("prices an option taken more than once, and a nested one under it, as often as one unit takes it", () => {
    expect(both([sel("o1", 3_000, { quantity: 2 })])).toEqual([26_000, 26_000]);
    expect(both([sel("o1", 3_000, { quantity: 2 }), sel("o2", 2_000, { parentOptionIds: ["o1"], quantity: 3 })])).toEqual([38_000, 38_000]);
  });

  it("does not price a line that repeats an option at one place in the tree, so the sum and the path map cannot disagree", () => {
    const repeated = { dishId: "d", options: [pick("o1"), pick("o1", [], 2)], quantity: 1 };
    expect(hasRepeatedPick(repeated)).toBe(true);
    expect(lineUnitPrice(menu, repeated, "web")).toBeNull();
    expect(hasRepeatedPick({ dishId: "d", options: [pick("o1"), pick("o2", ["o1"]), pick("o2")], quantity: 1 })).toBe(false);
  });

  it("counts the nested options in the threshold subtotal and in the portion price", () => {
    const line = offerLines([cartLine([sel("o1", 3_000), sel("o2", 2_000, { parentOptionIds: ["o1"] })])])[0]!;
    expect(cartSubtotal(menu, [{ ...line, quantity: 2 }], "web")).toBe(50_000);
    expect(portionCandidates(menu, [line], 2, "web")[0]?.price).toBe(25_000);
  });
});

describe("a change to a line is remembered per way and dish (regression)", () => {
  const menu = sizeMenu();
  const open = (shown: string[]) => ctx({ catalog: menu, channel: "web", cartDishIds: new Set(["coffee"]), shown, enabledWays: new Set<OfferWay>(["upsize", "headcount"]) });
  const portion = () => portionCandidates(menu, [coffeeLine("o-reg")], 3, "web");

  it("lets the portions of a dish through after its size step was shown, and not the size step twice", () => {
    const shown = [shownKey("upsize", "coffee")];
    expect(chooseOffer(portion(), open(shown))).toMatchObject({ dishId: "coffee", detail: { kind: "portion" } });
    expect(chooseOffer(upsizeCandidates(menu, [coffeeLine("o-reg")], "web"), open(shown))).toBeNull();
    expect(chooseOffer(portion(), open([shownKey("headcount", "coffee")]))).toBeNull();
  });

  it("keeps the key of a plain dish and of a card with no dish as before", () => {
    expect(shownKey("complement", "a")).toBe("a");
    expect(shownKey("threshold", null)).toBe("threshold");
  });
});

/* ROB-05b: the merchant's package. */
describe("bundleCandidates (ROB-05b)", () => {
  const menu = (over: { bundlePrice?: number; bundleGroups?: boolean; web?: { price: number | null; isAvailable: boolean } } = {}) => {
    const bundle = dish("pkg", { name: "Paket Kopi Roti", basePrice: over.bundlePrice ?? 40_000, ...(over.web ? { channelPrices: new Map([["web", over.web]]) } : {}) });
    const dishes = new Map([bundle, dish("kopi", { name: "Kopi", basePrice: 25_000 }), dish("roti", { name: "Roti", basePrice: 20_000 }), dish("teh", { name: "Teh", basePrice: 10_000, kind: "modifier" })].map((d) => [d.id, d] as const));
    return { dishes, groupsByDish: new Map(over.bundleGroups ? [["pkg", [{ id: "g" }]]] : []) } as unknown as Pick<Catalog, "dishes" | "groupsByDish">;
  };
  const bundles = [{ bundleDishId: "pkg", componentDishIds: ["kopi", "roti"] }];
  const plain = (dishId: string, quantity = 1) => ({ dishId, options: [], quantity, noted: false });

  it("offers the package when the cart holds every part as a plain line, with the saving read from the catalog", () => {
    expect(bundleCandidates(bundles, menu(), [plain("kopi"), plain("roti", 2)], "web")).toEqual([
      { dishId: "pkg", way: "bundle", rank: 4_000, price: 5_000, detail: { kind: "bundle", componentDishIds: ["kopi", "roti"], componentNames: ["Kopi", "Roti"] } },
    ]);
  });

  it("offers nothing when a part is missing or has a choice picked, when the package saves nothing, or when the package has choices of its own", () => {
    expect(bundleCandidates(bundles, menu(), [plain("kopi")], "web")).toEqual([]);
    expect(bundleCandidates(bundles, menu(), [plain("kopi"), { dishId: "roti", options: [pick("o1")], quantity: 1 }], "web")).toEqual([]);
    expect(bundleCandidates(bundles, menu({ bundlePrice: 45_000 }), [plain("kopi"), plain("roti")], "web")).toEqual([]);
    expect(bundleCandidates(bundles, menu({ bundlePrice: 50_000 }), [plain("kopi"), plain("roti")], "web")).toEqual([]);
    expect(bundleCandidates(bundles, menu({ bundleGroups: true }), [plain("kopi"), plain("roti")], "web")).toEqual([]);
  });

  it("does not count a line with a note, or one the page did not vouch for, as a plain part (the page swaps only plain lines)", () => {
    expect(bundleCandidates(bundles, menu(), [plain("kopi"), { ...plain("roti"), noted: true }], "web")).toEqual([]);
    expect(bundleCandidates(bundles, menu(), [plain("kopi"), { dishId: "roti", options: [], quantity: 1 }], "web")).toEqual([]);
  });

  it("prices on the guest's channel, and drops a package whose parts the menu does not know or are not items", () => {
    expect(bundleCandidates(bundles, menu({ web: { price: 42_000, isAvailable: true } }), [plain("kopi"), plain("roti")], "web")[0]?.price).toBe(3_000);
    expect(bundleCandidates([{ bundleDishId: "pkg", componentDishIds: ["kopi", "gone"] }], menu(), [plain("kopi")], "web")).toEqual([]);
    expect(bundleCandidates([{ bundleDishId: "pkg", componentDishIds: ["kopi", "teh"] }], menu(), [plain("kopi"), plain("teh")], "web")).toEqual([]);
  });

  it("puts the package with the biggest saving first", () => {
    const m = menu();
    m.dishes.set("pkg2", dish("pkg2", { basePrice: 20_000 }));
    const out = bundleCandidates([{ bundleDishId: "pkg", componentDishIds: ["kopi", "roti"] }, { bundleDishId: "pkg2", componentDishIds: ["kopi", "roti"] }], m, [plain("kopi"), plain("roti")], "web");
    expect(out.map((c) => [c.dishId, c.price, c.rank])).toEqual([["pkg2", 25_000, 4_000], ["pkg", 5_000, 4_001]]);
  });

  it("is chosen like a dish: not when the package is already in the cart or shown, in an excluded category, or when the way is off", () => {
    const m = menu();
    const candidates = bundleCandidates(bundles, m, [plain("kopi"), plain("roti")], "web");
    const base = { catalog: m as unknown as Catalog, enabledWays: new Set<OfferWay>(["bundle"]), cartDishIds: new Set(["kopi", "roti"]) };
    expect(chooseOffer(candidates, ctx(base))).toMatchObject({ dishId: "pkg", way: "bundle", price: 5_000, detail: { kind: "bundle" } });
    expect(chooseOffer(candidates, ctx({ ...base, cartDishIds: new Set(["kopi", "roti", "pkg"]) }))).toBeNull();
    expect(chooseOffer(candidates, ctx({ ...base, shown: ["pkg"] }))).toBeNull();
    expect(chooseOffer(candidates, ctx({ ...base, enabledWays: new Set<OfferWay>(["complement"]) }))).toBeNull();
    m.dishes.get("pkg")!.categoryIds = ["snack"];
    expect(chooseOffer(candidates, ctx({ ...base, excludedCategoryIds: new Set(["snack"]) }))).toBeNull();
  });

  it("says the saving and the parts in each tone, with only the names and the figure from the database", () => {
    const offer = { name: "Paket Kopi Roti", price: 5_000, detail: { kind: "bundle" as const, componentDishIds: ["a", "b", "c"], componentNames: ["Kopi", "Roti", "Teh"] } };
    expect(offerText("santai", offer)).toBe("Ganti Kopi, Roti dan Teh jadi Paket Kopi Roti, Kak? Hemat Rp5.000. Kalau tidak, lanjut saja.");
    expect(offerText("formal", offer)).toContain("mengganti Kopi, Roti dan Teh dengan Paket Kopi Roti");
    expect(offerText("english", offer)).toBe("Swap Kopi, Roti and Teh for Paket Kopi Roti? You save Rp5.000. If not, just carry on.");
    for (const tone of ["santai", "formal", "english"] as const) expect(offerText(tone, offer)).not.toMatch(/\btoko\b/i);
  });
});

import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { armFor, SPLIT_PRESETS } = await import("@/server/robot/arms");
const { answerHeadcount, offerForWeb, recordOfferEvent, subjectHash } = await import("@/server/robot/offer-service");
const { getRobotSettings, parseThreshold, saveOfferRules, saveWebSwitches } = await import("@/server/robot/settings");

/* Size step, threshold nudge and headcount question (ROB-05c, 05d, 05e, ADR-107). Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
describe("parseThreshold", () => {
  it("reads whole rupiah with or without thousands dots, and a short reward", () => {
    expect(parseThreshold("100000", "gratis es teh")).toEqual({ rupiah: 100_000, reward: "gratis es teh" });
    expect(parseThreshold(" 75.000 ", "  gratis   ongkir ")).toEqual({ rupiah: 75_000, reward: "gratis ongkir" });
    expect(parseThreshold("", "")).toBeNull();
    expect(parseThreshold(undefined, null)).toBeNull();
  });

  it("refuses one field without the other, a figure that is not whole rupiah or out of range, a long reward, and the word «toko»", () => {
    expect(() => parseThreshold("100000", "")).toThrow(/Hadiah/);
    expect(() => parseThreshold("", "gratis es teh")).toThrow(/Ambang/);
    for (const bad of ["abc", "1.5", "-5000", "999", "5000001", "1e5", "100000 rupiah"]) expect(() => parseThreshold(bad, "gratis")).toThrow(/Ambang/);
    expect(() => parseThreshold("50000", "x".repeat(61))).toThrow(/Hadiah/);
    expect(() => parseThreshold("50000", "Gratis dari Toko kami")).toThrow(/cabang/);
    expect(parseThreshold("50000", "gratis di tokoh")).not.toBeNull();
  });
});

describe.skipIf(!testDatabaseUrl)("the new offer ways against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const now = new Date("2026-11-07T03:00:00Z");
  const kopi = () => a.dishes["Kopi Susu"]!.id;
  const nasi = () => a.dishes["Nasi Ayam Sambal Matah"]!.id;
  const matcha = () => a.dishes["Matcha Latte"]!.id;
  const line = (dishId: string, optionIds: string[] = [], quantity = 1) => ({ dishId, options: optionIds.map((id) => ({ id, parents: [] as string[], qty: 1 })), quantity });
  const reg = () => line(kopi(), [a.sizeOptions.regular]);
  const ask = (m: Menu, over: Partial<Parameters<typeof offerForWeb>[1]> = {}) =>
    offerForWeb(db, { merchantId: m.merchantId, storeId: m.storeIds[0]!, channel: "dine_in", sessionId: randomUUID(), cartDishIds: [], cartLines: [], shown: [], stopped: false, notFit: [], lang: "id", now, ...over });
  const withLines = (lines: ReturnType<typeof line>[], over: Partial<Parameters<typeof offerForWeb>[1]> = {}) => ask(a, { cartDishIds: lines.map((l) => l.dishId), cartLines: lines, ...over });
  const rows = (offerId: string) => db.selectFrom("robot_offer_log").selectAll().where("offer_id", "=", offerId).orderBy("event").execute();
  const active = (extra: Parameters<typeof saveOfferRules>[3] = [], ways?: string[], split?: string, threshold?: { rupiah: unknown; reward: unknown }) =>
    saveOfferRules(db, a.merchantId, "active", extra, ways, split, threshold);

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "ways-a");
    b = await seedMerchant(db, "ways-b");
    for (const m of [a, b]) await saveWebSwitches(db, m.merchantId, new Set(m.storeIds), new Set());
  });
  afterAll(async () => {
    await db.destroy();
  });

  describe("naik ukuran", () => {
    it("offers the next size step of a dish in the cart, with the difference from the database and a template line, and logs it with the dish", async () => {
      await active([], ["upsize"]);
      const offer = await withLines([reg()]);
      expect(offer).toMatchObject({ dishId: kopi(), way: "upsize", name: "Kopi Susu", priceRupiah: 6_000, reason: null, action: { kind: "upsize", optionId: a.sizeOptions.large, fromOptionId: a.sizeOptions.regular, optionName: "Large" } });
      expect(offer!.text).toBe("Naik ke Large untuk Kopi Susu, Kak? Selisihnya Rp6.000 per item. Kalau tidak, lanjut saja.");
      const [row] = await rows(offer!.offerId);
      expect(row).toMatchObject({ merchant_id: a.merchantId, store_id: a.storeIds[0], way: "upsize", dish_id: kopi(), channel: "web", event: "shown", price_rupiah: 6_000 });
      expect((await withLines([reg()], { lang: "en" }))!.text).toBe("Go up to Large for Kopi Susu? It is Rp6.000 more per item. If not, just carry on.");
    });

    it("reads the price of the step from the database whatever the browser says, and runs only when the browser names the cart's lines", async () => {
      await db.insertInto("option_price_overrides").values({ option_id: a.sizeOptions.large, store_id: a.storeIds[0]!, channel: "dine_in", price_delta: 9_000 }).execute();
      expect((await withLines([reg()]))?.priceRupiah).toBe(9_000);
      expect((await withLines([reg()], { channel: "takeaway" }))?.priceRupiah).toBe(6_000);
      await db.deleteFrom("option_price_overrides").where("option_id", "=", a.sizeOptions.large).execute();
      expect(await ask(a, { cartDishIds: [kopi()] })).toBeNull();
      // The top step has no step above it.
      expect(await withLines([line(kopi(), [a.sizeOptions.large])])).toBeNull();
    });

    it("runs only at the active level and only while its switch is on", async () => {
      await saveOfferRules(db, a.merchantId, "soft", []);
      expect(await withLines([reg()])).toBeNull();
      await active([], ["complement", "together", "context", "threshold"]);
      expect(await withLines([reg()])).toBeNull();
      await active([], ["upsize"]);
      expect(await withLines([reg()])).not.toBeNull();
    });

    it("never offers it for an excluded category, a sold-out or unsold dish, or a step that is off the menu", async () => {
      await active([a.dishes["Kopi Susu"]!.categoryId], ["upsize"]);
      expect(await withLines([reg()])).toBeNull();
      await active([], ["upsize"]);
      await db.insertInto("store_dish_not_sold").values({ store_id: a.storeIds[0]!, dish_id: kopi() }).execute();
      expect(await withLines([reg()])).toBeNull();
      await db.deleteFrom("store_dish_not_sold").where("dish_id", "=", kopi()).execute();
      const large = (await db.selectFrom("customization_options").select("child_dish_id").where("id", "=", a.sizeOptions.large).executeTakeFirstOrThrow()).child_dish_id;
      await db.updateTable("dishes").set({ is_active: false }).where("id", "=", large).execute();
      expect(await withLines([reg()])).toBeNull();
      await db.updateTable("dishes").set({ is_active: true }).where("id", "=", large).execute();
      expect(await withLines([reg()])).not.toBeNull();
    });

    it("counts toward the two per conversation and never repeats for the same dish", async () => {
      const session = randomUUID();
      expect(await withLines([reg()], { sessionId: session })).not.toBeNull();
      expect(await withLines([reg()], { sessionId: session })).toBeNull();
      expect(await withLines([reg()], { sessionId: randomUUID(), shown: [matcha(), nasi()] })).toBeNull();
    });

    it("still proposes the portions of a dish after its size step was shown (regression)", async () => {
      await active([], ["upsize", "headcount"]);
      const session = randomUUID();
      const lines = [reg()];
      const step = await withLines(lines, { sessionId: session });
      expect(step?.way).toBe("upsize");
      const question = await withLines(lines, { sessionId: session });
      expect(question?.action).toEqual({ kind: "question" });
      const follow = await answerHeadcount(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, channel: "dine_in", sessionId: session, cartDishIds: [kopi()], cartLines: lines, shown: [], stopped: false, notFit: [], lang: "id", now, offerId: question!.offerId, people: 3 });
      expect(follow).toMatchObject({ dishId: kopi(), way: "headcount", action: { kind: "portion", addQuantity: 2 } });
    });

    it("prices nested options and repeated options like the page does (regression)", async () => {
      await active([], ["threshold"], undefined, { rupiah: "100000", reward: "gratis es teh" });
      // Nasi 48.000 + Matcha 35.000 = 83.000; an option the catalog prices at 6.000, taken three times, adds 18.000 and passes the threshold.
      const twice = { dishId: matcha(), options: [{ id: a.sizeOptions.large, parents: [] as string[], qty: 3 }], quantity: 1 };
      expect(await withLines([line(nasi()), twice])).toBeNull();
      expect((await withLines([line(nasi()), line(matcha())]))?.priceRupiah).toBe(17_000);
    });

    it("ignores lines and options of another merchant", async () => {
      await saveOfferRules(db, b.merchantId, "active", []);
      expect(await ask(b, { cartDishIds: [kopi()], cartLines: [reg()] })).toBeNull();
      const own = line(b.dishes["Kopi Susu"]!.id, [b.sizeOptions.regular]);
      expect(await ask(b, { cartDishIds: [own.dishId], cartLines: [own] })).toMatchObject({ dishId: own.dishId, priceRupiah: 6_000 });
      // Merchant B's option id on merchant A's dish picks nothing there.
      expect(await withLines([line(kopi(), [b.sizeOptions.regular])])).toBeNull();
    });
  });

  describe("pendorong ambang", () => {
    const set = (rupiah: unknown = "100.000", reward: unknown = "gratis es teh") => active([], ["threshold"], undefined, { rupiah, reward });

    it("says nothing the merchant did not set: no threshold, no nudge", async () => {
      await active([], ["threshold"], undefined, { rupiah: "", reward: "" });
      expect((await getRobotSettings(db, a.merchantId)).threshold).toBeNull();
      expect(await withLines([line(nasi()), line(matcha())])).toBeNull();
    });

    it("offers it when the cart is near the threshold and has not passed it, with the figure from the database prices", async () => {
      await set();
      expect((await getRobotSettings(db, a.merchantId)).threshold).toEqual({ rupiah: 100_000, reward: "gratis es teh" });
      const offer = await withLines([line(nasi()), line(matcha())]);
      expect(offer).toMatchObject({ dishId: null, way: "threshold", priceRupiah: 17_000, action: { kind: "nudge" } });
      expect(offer!.text).toBe("Tambah Rp17.000 lagi, dapat gratis es teh, Kak. Kalau tidak, lanjut saja.");
      expect((await rows(offer!.offerId))[0]).toMatchObject({ way: "threshold", dish_id: null, event: "shown", price_rupiah: 17_000 });
      expect((await withLines([line(nasi()), line(matcha())], { lang: "en" }))!.text).toBe("Add Rp17.000 more to get gratis es teh. If not, just carry on.");
    });

    it("prices a dish with its options, and a quantity, from the catalog", async () => {
      await set();
      // 2 x (28.000 + 6.000) = 68.000: the gap of 32.000 is above 30 percent of 100.000.
      expect(await withLines([line(kopi(), [a.sizeOptions.large], 2)], { notFit: ["upsize"] })).toBeNull();
      // 3 x 28.000 = 84.000: the gap of 16.000 is under it.
      expect((await withLines([line(kopi(), [a.sizeOptions.regular], 3)], { notFit: ["upsize"] }))?.priceRupiah).toBe(16_000);
    });

    it("is silent when the gap is 30 percent or more, when the cart has passed the threshold, and when the cart is empty", async () => {
      await set();
      expect(await withLines([line(nasi())])).toBeNull();
      expect(await withLines([line(nasi()), line(matcha()), line(kopi())])).toBeNull();
      expect(await ask(a)).toBeNull();
    });

    it("shows once per conversation and counts in the two", async () => {
      await set();
      const session = randomUUID();
      const cart = [line(nasi()), line(matcha())];
      expect(await withLines(cart, { sessionId: session })).not.toBeNull();
      expect(await withLines(cart, { sessionId: session })).toBeNull();
      expect(await withLines(cart, { sessionId: randomUUID(), shown: [kopi(), nasi()] })).toBeNull();
    });

    it("is off while its switch is off, and another merchant's threshold never reaches this one", async () => {
      await active([], ["upsize"], undefined, { rupiah: "100000", reward: "gratis es teh" });
      expect(await withLines([line(nasi()), line(matcha())])).toBeNull();
      expect((await getRobotSettings(db, b.merchantId)).threshold).toBeNull();
      await saveOfferRules(db, b.merchantId, "active", [], ["threshold"]);
      expect(await ask(b, { cartDishIds: [b.dishes["Nasi Ayam Sambal Matah"]!.id], cartLines: [line(b.dishes["Nasi Ayam Sambal Matah"]!.id), line(b.dishes["Matcha Latte"]!.id)] })).toBeNull();
    });

    it("saves and clears the threshold, leaves it alone when not given, and refuses a bad figure without changing the rest", async () => {
      await set("50000", "gratis ongkir");
      await saveOfferRules(db, a.merchantId, "active", []);
      expect((await getRobotSettings(db, a.merchantId)).threshold).toEqual({ rupiah: 50_000, reward: "gratis ongkir" });
      await expect(saveOfferRules(db, a.merchantId, "soft", [], undefined, undefined, { rupiah: "50", reward: "x" })).rejects.toMatchObject({ field: "thresholdRupiah" });
      expect(await getRobotSettings(db, a.merchantId)).toMatchObject({ offerLevel: "active", threshold: { rupiah: 50_000 } });
      await expect(db.updateTable("robot_settings").set({ threshold_reward: null }).where("merchant_id", "=", a.merchantId).execute()).rejects.toThrow();
      await saveOfferRules(db, a.merchantId, "active", [], undefined, undefined, { rupiah: "", reward: "" });
      expect((await getRobotSettings(db, a.merchantId)).threshold).toBeNull();
    });
  });

  describe("tanya jumlah orang", () => {
    const cart = () => [line(nasi())];
    const answer = (offerId: string, people: number, sessionId: string, over: Partial<Parameters<typeof answerHeadcount>[1]> = {}) =>
      answerHeadcount(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, channel: "dine_in", sessionId, cartDishIds: cart().map((l) => l.dishId), cartLines: cart(), shown: [], stopped: false, notFit: [], lang: "id", now, offerId, people, ...over });

    it("asks «Untuk berapa orang?» once, with no dish, and logs the question", async () => {
      await active([], ["headcount"]);
      const session = randomUUID();
      const question = await withLines(cart(), { sessionId: session });
      expect(question).toMatchObject({ dishId: null, way: "headcount", priceRupiah: 0, text: "Untuk berapa orang?", action: { kind: "question" } });
      expect((await rows(question!.offerId))[0]).toMatchObject({ way: "headcount", dish_id: null, event: "shown", price_rupiah: 0, answer: null });
      expect(await withLines(cart(), { sessionId: session })).toBeNull();
      expect((await withLines(cart(), { lang: "en" }))!.text).toBe("How many people is this for?");
    });

    it("waits for the guest's first dish, and stops after a stop or when its switch is off", async () => {
      await active([], ["headcount"]);
      expect(await ask(a)).toBeNull();
      expect(await withLines(cart(), { stopped: true })).toBeNull();
      await active([], ["upsize"]);
      expect(await withLines(cart())).toBeNull();
    });

    it("is not a dish offer: it comes after two offers, and it does not use up either of them", async () => {
      await active([], ["headcount", "upsize"]);
      expect((await withLines(cart(), { shown: [kopi(), matcha()] }))?.action).toEqual({ kind: "question" });
      const session = randomUUID();
      expect((await withLines([reg(), ...cart()], { sessionId: session }))?.way).toBe("upsize");
      // Upsize is rank-first; the question follows on the next add, then nothing more.
      const next = await withLines([line(kopi(), [a.sizeOptions.large]), ...cart()], { sessionId: session });
      expect(next?.action).toEqual({ kind: "question" });
      expect(await withLines(cart(), { sessionId: session })).toBeNull();
    });

    it("logs the answer once on the question's row and proposes the portions the cart lacks, priced from the database", async () => {
      await active([], ["headcount"]);
      const session = randomUUID();
      const question = (await withLines(cart(), { sessionId: session }))!;
      const follow = await answer(question.offerId, 3, session);
      expect(follow).toMatchObject({ dishId: nasi(), way: "headcount", priceRupiah: 96_000, action: { kind: "portion", addQuantity: 2 } });
      expect(follow!.text).toBe("Untuk 3 orang, tambah 2 Nasi Ayam Sambal Matah lagi (Rp96.000), Kak? Kalau tidak, lanjut saja.");
      const own = await rows(question.offerId);
      expect(own.map((r) => r.event)).toEqual(["accepted", "shown"]);
      expect(own.find((r) => r.event === "accepted")).toMatchObject({ way: "headcount", dish_id: null, answer: 3 });
      expect((await rows(follow!.offerId))[0]).toMatchObject({ way: "headcount", dish_id: nasi(), price_rupiah: 96_000, event: "shown" });
      // A second answer changes nothing and offers nothing.
      expect(await answer(question.offerId, 2, session)).toBeNull();
      expect((await rows(question.offerId)).filter((r) => r.event === "accepted")).toHaveLength(1);
    });

    it("proposes nothing when the cart already has a portion for each person, but still logs the answer", async () => {
      await active([], ["headcount"]);
      const session = randomUUID();
      const question = (await withLines(cart(), { sessionId: session }))!;
      expect(await answer(question.offerId, 1, session)).toBeNull();
      expect((await rows(question.offerId)).find((r) => r.event === "accepted")?.answer).toBe(1);
    });

    it("counts the portion proposal in the two per conversation, and honours a stop", async () => {
      await active([], ["headcount"]);
      const full = randomUUID();
      const question = (await withLines(cart(), { sessionId: full }))!;
      expect(await answer(question.offerId, 4, full, { shown: [kopi(), matcha()] })).toBeNull();
      const stopped = randomUUID();
      const asked = (await withLines(cart(), { sessionId: stopped }))!;
      expect(await answer(asked.offerId, 4, stopped, { stopped: true })).toBeNull();
      // Both answers are still logged; only the proposal is withheld.
      for (const q of [question, asked]) expect((await rows(q.offerId)).some((r) => r.event === "accepted" && r.answer === 4)).toBe(true);
    });

    it("refuses an answer from another session, for a number outside 1 to 5, for a question that is not there, and from another merchant", async () => {
      await active([], ["headcount"]);
      const session = randomUUID();
      const question = (await withLines(cart(), { sessionId: session }))!;
      const accepted = () => db.selectFrom("robot_offer_log").select("id").where("offer_id", "=", question.offerId).where("event", "=", "accepted").execute();
      expect(await answer(question.offerId, 3, randomUUID())).toBeNull();
      expect(await answer(question.offerId, 0, session)).toBeNull();
      expect(await answer(question.offerId, 6, session)).toBeNull();
      expect(await answer(question.offerId, 2.5, session)).toBeNull();
      expect(await answer(randomUUID(), 3, session)).toBeNull();
      expect(await answerHeadcount(db, { merchantId: b.merchantId, storeId: b.storeIds[0]!, channel: "dine_in", sessionId: session, cartDishIds: [], cartLines: [], shown: [], stopped: false, notFit: [], lang: "id", now, offerId: question.offerId, people: 3 })).toBeNull();
      expect(await accepted()).toHaveLength(0);
      // A dish offer cannot be answered as a question.
      await active([], ["upsize"]);
      const dishOffer = (await withLines([reg()], { sessionId: session }))!;
      expect(await answer(dishOffer.offerId, 3, session)).toBeNull();
    });

    it("lets the guest skip it, and «tidak pas» keeps it off for the session", async () => {
      await active([], ["headcount"]);
      const session = randomUUID();
      const question = (await withLines(cart(), { sessionId: session }))!;
      const base = { merchantId: a.merchantId, storeId: a.storeIds[0]!, sessionId: session, offerId: question.offerId };
      expect(await recordOfferEvent(db, { ...base, event: "declined" })).toBe(true);
      expect((await rows(question.offerId)).map((r) => r.event)).toEqual(["declined", "shown"]);
      const other = randomUUID();
      const asked = (await withLines(cart(), { sessionId: other }))!;
      expect(await recordOfferEvent(db, { ...base, sessionId: other, offerId: asked.offerId, event: "not_fit" })).toBe(true);
      expect(await withLines(cart(), { sessionId: other, notFit: [] })).toBeNull();
    });
  });

  describe("the random split (ROB-06a)", () => {
    const sessionIn = (m: Menu, arm: "core" | "full") => {
      for (;;) {
        const id = randomUUID();
        if (armFor(subjectHash("web", m.merchantId, id)!, SPLIT_PRESETS.proof) === arm) return id;
      }
    };

    it("gives the core arm none of the new ways and the full arm all of them", async () => {
      await active([], undefined, "proof", { rupiah: "100000", reward: "gratis es teh" });
      const upsizeCart = [reg()];
      expect(await withLines(upsizeCart, { sessionId: sessionIn(a, "core") })).toBeNull();
      expect(await withLines([line(nasi()), line(matcha())], { sessionId: sessionIn(a, "core") })).toBeNull();
      expect(await withLines(cart(), { sessionId: sessionIn(a, "core") })).toBeNull();
      expect(await withLines(upsizeCart, { sessionId: sessionIn(a, "full") })).toMatchObject({ way: "upsize" });
      expect(await withLines([line(nasi()), line(matcha())], { sessionId: sessionIn(a, "full") })).toMatchObject({ way: "threshold" });
      expect(await withLines(cart(), { sessionId: sessionIn(a, "full") })).toMatchObject({ way: "headcount" });
      const [logged] = await db.selectFrom("robot_offer_log").select("arm").where("merchant_id", "=", a.merchantId).where("way", "=", "headcount").where("arm", "is not", null).limit(1).execute();
      expect(logged?.arm).toBe("full");
      await active([], undefined, "none");
    });

    function cart() {
      return [line(nasi())];
    }
  });
});

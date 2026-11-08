import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { CORE_WAYS, SPLIT_PRESETS, armFor, assignArm, splitActive, splitKeyOf, waysForArm } = await import("@/server/robot/arms");
const { armForWeb, offerForWeb, subjectHash } = await import("@/server/robot/offer-service");
const { getRobotSettings, saveOfferRules, saveWebSwitches } = await import("@/server/robot/settings");

/* The random split of Kak Servi's offers (ROB-06a, ADR-107). The database part runs only with TEST_DATABASE_URL=postgres://... npm test */
const hashes = (n: number, merchant = "m1") => Array.from({ length: n }, (_, i) => subjectHash("web", merchant, `session-${i}`, { NODE_ENV: "test" })!);

describe("the draw", () => {
  it("gives a subject the same arm every time", () => {
    const [hash] = hashes(1);
    const first = armFor(hash!, SPLIT_PRESETS.proof);
    for (let i = 0; i < 5; i++) expect(armFor(hash!, SPLIT_PRESETS.proof)).toBe(first);
  });

  it("spreads subjects close to the weights", () => {
    for (const preset of [SPLIT_PRESETS.proof, SPLIT_PRESETS.steady]) {
      const n = 20_000;
      const counts = { control: 0, core: 0, full: 0 };
      for (const hash of hashes(n)) counts[armFor(hash, preset)]++;
      for (const arm of ["control", "core", "full"] as const) expect(Math.abs(counts[arm] / n - preset[arm] / 100)).toBeLessThan(0.015);
    }
  });

  it("puts everyone in full without a split and nobody in full at 100 percent control", () => {
    for (const hash of hashes(500)) {
      expect(armFor(hash, SPLIT_PRESETS.none)).toBe("full");
      expect(armFor(hash, { control: 100, core: 0, full: 0 })).toBe("control");
    }
  });

  it("is not the same draw for another merchant's key", () => {
    const a = hashes(2_000, "m1").map((h) => armFor(h, SPLIT_PRESETS.proof));
    const b = hashes(2_000, "m2").map((h) => armFor(h, SPLIT_PRESETS.proof));
    expect(a.filter((arm, i) => arm !== b[i]).length).toBeGreaterThan(500);
  });

  it("has no effect while the level is off or no split is set", () => {
    expect(splitActive("off", SPLIT_PRESETS.proof)).toBe(false);
    expect(splitActive("soft", SPLIT_PRESETS.none)).toBe(false);
    expect(splitActive("soft", SPLIT_PRESETS.proof)).toBe(true);
    expect(splitActive("active", SPLIT_PRESETS.steady)).toBe(true);
  });

  it("gives control no ways and core only ways 1, 2 and 8", () => {
    const all = new Set(["complement", "together", "context", "bundle", "upsize"] as const);
    expect(waysForArm("control", all).size).toBe(0);
    expect([...waysForArm("core", all)].sort()).toEqual([...CORE_WAYS].sort());
    expect(waysForArm("full", all)).toEqual(all);
  });

  it("reads the preset back from the weights", () => {
    for (const key of ["none", "proof", "steady"] as const) expect(splitKeyOf(SPLIT_PRESETS[key])).toBe(key);
    expect(splitKeyOf({ control: 30, core: 30, full: 40 })).toBe("custom");
  });
});

describe.skipIf(!testDatabaseUrl)("the split against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const now = new Date("2026-11-07T03:00:00Z");
  const sessionIn = (merchant: Menu, arm: "control" | "core" | "full", weights = SPLIT_PRESETS.proof) => {
    for (;;) {
      const id = randomUUID();
      if (armFor(subjectHash("web", merchant.merchantId, id)!, weights) === arm) return id;
    }
  };
  const ask = (m: Menu, sessionId: string) =>
    offerForWeb(db, { merchantId: m.merchantId, storeId: m.storeIds[0]!, channel: "dine_in", sessionId, cartDishIds: [m.dishes["Nasi Ayam Sambal Matah"]!.id], shown: [], stopped: false, notFit: [], lang: "id", now });
  const logged = (sessionId: string, m: Menu) =>
    db.selectFrom("robot_offer_log").select("arm").where("merchant_id", "=", m.merchantId).where("subject_hash", "=", subjectHash("web", m.merchantId, sessionId)!).execute();

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "arms-a");
    b = await seedMerchant(db, "arms-b");
    for (const m of [a, b]) {
      await db.insertInto("pairing_rules").values({ merchant_id: m.merchantId, when_category_id: m.dishes["Nasi Ayam Sambal Matah"]!.categoryId, suggest_category_ids: [m.dishes["Matcha Latte"]!.categoryId] }).execute();
      await saveWebSwitches(db, m.merchantId, new Set(m.storeIds), new Set());
    }
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("saves the split as a preset and refuses anything else, leaving it alone when none is given", async () => {
    expect((await getRobotSettings(db, a.merchantId)).arms).toEqual(SPLIT_PRESETS.none);
    await saveOfferRules(db, a.merchantId, "soft", [], undefined, "proof");
    expect((await getRobotSettings(db, a.merchantId)).arms).toEqual(SPLIT_PRESETS.proof);
    await expect(saveOfferRules(db, a.merchantId, "soft", [], undefined, "70-30")).rejects.toMatchObject({ field: "split" });
    await saveOfferRules(db, a.merchantId, "soft", []);
    expect((await getRobotSettings(db, a.merchantId)).arms).toEqual(SPLIT_PRESETS.proof);
    // Another merchant is untouched.
    expect((await getRobotSettings(db, b.merchantId)).arms).toEqual(SPLIT_PRESETS.none);
  });

  it("shows control no offer at all, and the log holds nothing for it", async () => {
    const control = sessionIn(a, "control");
    expect(await ask(a, control)).toBeNull();
    expect(await logged(control, a)).toHaveLength(0);
    // The same session still gets an assignment, so its orders count as control.
    expect(await armForWeb(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, sessionId: control, now })).toMatchObject({ split: true, arm: "control" });
  });

  it("offers core and full guests, and logs the arm with the offer", async () => {
    for (const arm of ["core", "full"] as const) {
      const session = sessionIn(a, arm);
      expect(await ask(a, session)).toMatchObject({ way: "complement" });
      expect(await logged(session, a)).toEqual([{ arm }]);
    }
  });

  it("assigns once: a later change of the weights moves nobody", async () => {
    const session = sessionIn(a, "control");
    const first = await armForWeb(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, sessionId: session, now });
    // Switching the split off puts everyone back in full; switching it on again returns the session to the arm it was given.
    await saveOfferRules(db, a.merchantId, "soft", [], undefined, "none");
    expect(await ask(a, session)).not.toBeNull();
    await saveOfferRules(db, a.merchantId, "soft", [], undefined, "steady");
    const again = await armForWeb(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, sessionId: session, now });
    expect(again).toEqual(first);
    await saveOfferRules(db, a.merchantId, "soft", [], undefined, "proof");
  });

  it("has no effect while the level is off: no assignment is written and the page sees no split", async () => {
    await saveOfferRules(db, a.merchantId, "off", [], undefined, "proof");
    const session = sessionIn(a, "control");
    expect(await armForWeb(db, { merchantId: a.merchantId, storeId: a.storeIds[0]!, sessionId: session, now })).toEqual({ split: false });
    const rows = await db.selectFrom("robot_arm_assignment").select("id").where("subject_hash", "=", subjectHash("web", a.merchantId, session)!).execute();
    expect(rows).toHaveLength(0);
    await saveOfferRules(db, a.merchantId, "soft", [], undefined, "proof");
  });

  it("makes no split for a merchant who set none, even when another merchant did", async () => {
    await saveOfferRules(db, b.merchantId, "soft", []);
    const session = sessionIn(a, "control");
    expect(await armForWeb(db, { merchantId: b.merchantId, storeId: b.storeIds[0]!, sessionId: session, now })).toEqual({ split: false });
    expect(await ask(b, session)).toMatchObject({ way: "complement" });
    expect(await logged(session, b)).toEqual([{ arm: null }]);
  });

  it("keeps assignments per merchant: the same subject hash may sit in different arms for two merchants", async () => {
    const hash = hashes(1, "x")[0]!;
    const one = await assignArm(db, { merchantId: a.merchantId, channel: "web", subjectHash: hash, weights: SPLIT_PRESETS.none });
    const two = await assignArm(db, { merchantId: b.merchantId, channel: "web", subjectHash: hash, weights: { control: 100, core: 0, full: 0 } });
    expect(one.arm).toBe("full");
    expect(two.arm).toBe("control");
    expect(one.id).not.toBe(two.id);
    expect((await assignArm(db, { merchantId: a.merchantId, channel: "web", subjectHash: hash, weights: { control: 100, core: 0, full: 0 } })).id).toBe(one.id);
  });
});

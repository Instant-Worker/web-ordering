import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { DEFAULT_NAME, getExcludedCategoryIds, getRobotSettings, isWebEnabled, listStoreWeb, saveCharacter, saveOfferRules, saveWebSwitches } = await import("@/server/robot/settings");

/* Kak Servi settings (ROB-01b, ADR-107). Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
describe.skipIf(!testDatabaseUrl)("Kak Servi settings against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "robot-a");
    b = await seedMerchant(db, "robot-b");
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("reads everything off for a merchant with no row", async () => {
    expect(await getRobotSettings(db, a.merchantId)).toEqual({ displayName: DEFAULT_NAME, offerLevel: "off" });
    expect(await getExcludedCategoryIds(db, a.merchantId)).toEqual([]);
    for (const s of await listStoreWeb(db, a.merchantId)) expect(s.webEnabled).toBe(false);
    expect(await isWebEnabled(db, a.merchantId, a.storeIds[0]!)).toBe(false);
  });

  it("keeps a trimmed name of 1 to 30 characters and refuses the rest", async () => {
    await saveCharacter(db, a.merchantId, "  Kak   Nia ");
    expect((await getRobotSettings(db, a.merchantId)).displayName).toBe("Kak Nia");
    for (const bad of ["", "   ", "x".repeat(31), null, 7]) await expect(saveCharacter(db, a.merchantId, bad)).rejects.toMatchObject({ field: "displayName" });
    expect((await getRobotSettings(db, a.merchantId)).displayName).toBe("Kak Nia");
    await saveCharacter(db, a.merchantId, "😀".repeat(30));
    await expect(saveCharacter(db, a.merchantId, "😀".repeat(31))).rejects.toMatchObject({ field: "displayName" });
    await saveCharacter(db, a.merchantId, "Kak Nia");
    expect((await getRobotSettings(db, b.merchantId)).displayName).toBe(DEFAULT_NAME);
  });

  it("saves the offer level and replaces the excluded categories; the name stays", async () => {
    const [c1, c2] = [...new Set(Object.values(a.dishes).map((d) => d.categoryId))];
    await saveOfferRules(db, a.merchantId, "soft", [c1!, c2!, c1!]);
    expect(await getRobotSettings(db, a.merchantId)).toEqual({ displayName: "Kak Nia", offerLevel: "soft" });
    expect((await getExcludedCategoryIds(db, a.merchantId)).sort()).toEqual([c1!, c2!].sort());
    await saveOfferRules(db, a.merchantId, "active", [c2!]);
    expect(await getExcludedCategoryIds(db, a.merchantId)).toEqual([c2]);
    await saveOfferRules(db, a.merchantId, "off", []);
    expect(await getExcludedCategoryIds(db, a.merchantId)).toEqual([]);
  });

  it("refuses an unknown level and a category of another merchant, and changes nothing", async () => {
    const own = Object.values(a.dishes)[0]!.categoryId;
    const other = Object.values(b.dishes)[0]!.categoryId;
    await saveOfferRules(db, a.merchantId, "soft", [own]);
    await expect(saveOfferRules(db, a.merchantId, "loud", [])).rejects.toMatchObject({ field: "offerLevel" });
    await expect(saveOfferRules(db, a.merchantId, "active", [own, other])).rejects.toThrow("Kategori tidak ditemukan.");
    expect(await getRobotSettings(db, a.merchantId)).toMatchObject({ offerLevel: "soft" });
    expect(await getExcludedCategoryIds(db, a.merchantId)).toEqual([own]);
    expect(await getExcludedCategoryIds(db, b.merchantId)).toEqual([]);
  });

  it("switches the web chat per branch, and ignores branches that are not the merchant's", async () => {
    const [s1, s2] = a.storeIds;
    await saveWebSwitches(db, a.merchantId, new Set([s1!, b.storeIds[0]!]));
    expect(await isWebEnabled(db, a.merchantId, s1!)).toBe(true);
    expect(await isWebEnabled(db, a.merchantId, s2!)).toBe(false);
    expect((await listStoreWeb(db, a.merchantId)).filter((s) => s.webEnabled).map((s) => s.storeId)).toEqual([s1]);
    expect(await isWebEnabled(db, b.merchantId, b.storeIds[0]!)).toBe(false);
    expect(await db.selectFrom("robot_store_settings").select("store_id").where("merchant_id", "=", b.merchantId).execute()).toEqual([]);
    await saveWebSwitches(db, a.merchantId, new Set());
    expect((await listStoreWeb(db, a.merchantId)).every((s) => !s.webEnabled)).toBe(true);
  });
});

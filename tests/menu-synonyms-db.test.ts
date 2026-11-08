import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { saveDishSynonyms, listDishSynonyms } = await import("@/server/menu/synonyms");
const { loadSynonyms } = await import("@/server/robot/synonyms");

/* Other names of a dish in Studio (ROB-11, #1108). Runs only with TEST_DATABASE_URL=postgres://... npm test */
describe.skipIf(!testDatabaseUrl)("dish synonyms against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  let actorA: { merchantId: string; membershipId: string | null };

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "syn-a");
    b = await seedMerchant(db, "syn-b");
    actorA = { merchantId: a.merchantId, membershipId: null };
  });
  afterAll(async () => {
    await db.destroy();
  });

  const kopi = () => a.dishes["Kopi Susu"]!.id;
  const americano = () => a.dishes["Americano"]!.id;

  it("saves the names and lists them, and a second save replaces the first", async () => {
    await saveDishSynonyms(db, actorA, kopi(), "kopsu, es kopi susu");
    expect(await listDishSynonyms(db, a.merchantId, kopi())).toEqual(["kopsu", "es kopi susu"]);
    await saveDishSynonyms(db, actorA, kopi(), "kopsu");
    expect(await listDishSynonyms(db, a.merchantId, kopi())).toEqual(["kopsu"]);
    await saveDishSynonyms(db, actorA, kopi(), "");
    expect(await listDishSynonyms(db, a.merchantId, kopi())).toEqual([]);
  });
  it("refuses a word another dish already uses, naming that dish", async () => {
    await saveDishSynonyms(db, actorA, kopi(), "kopsu");
    await expect(saveDishSynonyms(db, actorA, americano(), "KOPSU")).rejects.toThrow(/Kopi Susu/);
  });
  it("refuses the dish's own name and another dish's name", async () => {
    await expect(saveDishSynonyms(db, actorA, kopi(), "kopi susu")).rejects.toThrow(/sudah nama menu ini/);
    await expect(saveDishSynonyms(db, actorA, kopi(), "americano")).rejects.toThrow(/sudah nama menu lain/);
  });
  it("refuses a dish of another merchant and keeps each merchant's names apart", async () => {
    await expect(saveDishSynonyms(db, actorA, b.dishes["Kopi Susu"]!.id, "kopsu")).rejects.toThrow(/tidak ditemukan/);
    await saveDishSynonyms(db, { merchantId: b.merchantId, membershipId: null }, b.dishes["Kopi Susu"]!.id, "kopsu");
    expect((await loadSynonyms(db, a.merchantId)).map((s) => s.dishId)).toEqual([kopi()]);
  });
});

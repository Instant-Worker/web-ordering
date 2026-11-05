import { readFileSync } from "node:fs";
import path from "node:path";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { MAX_STAFF_PER_STORE, WaOrderError, addStaffContact, getWaOrderSettings, listStaffContacts, orderLink, parsePrefix, removeStaffContact, saveWaOrderSettings } =
  await import("@/server/order/wa/settings");

/*
 * Order by WhatsApp, part d1 (ADR-090, #764): the settings a merchant changes in Studio. Runs only with a
 * disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
describe("order link", () => {
  it("names the store as the conversation reads it", () => {
    expect(orderLink("+6287897747283", "NOSTRO", "TEBET")).toBe("https://wa.me/6287897747283?text=PESAN%20NOSTRO-TEBET");
    expect(orderLink("+6287897747283", "NOSTRO", "blok_m 2")).toBe("https://wa.me/6287897747283?text=PESAN%20NOSTRO-BLOK-M-2");
  });
  it("is empty until the number, the prefix and the store code all exist", () => {
    expect(orderLink(null, "NOSTRO", "TEBET")).toBeNull();
    expect(orderLink("+6287897747283", null, "TEBET")).toBeNull();
    expect(orderLink("+6287897747283", "NOSTRO", null)).toBeNull();
  });
  it("takes a prefix of 2 to 20 letters or digits, in capitals", () => {
    expect(parsePrefix(" nostro ")).toBe("NOSTRO");
    expect(parsePrefix("")).toBeNull();
    for (const bad of ["a", "no stro", "nostro-cafe", "x".repeat(21)]) expect(() => parsePrefix(bad)).toThrow(WaOrderError);
  });
});

describe.skipIf(!testDatabaseUrl)("order WhatsApp settings against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const on = { enabled: true, aiEnabled: true, tone: "santai", codePrefix: "nostro" };

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "nostro-a");
    b = await seedMerchant(db, "nostro-b");
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("holds the permission, and gives it to each merchant's Owner role only", async () => {
    // Roles exist before the migration only on a live database, so seed Owner and a starter role for both merchants
    // and apply the grant statement of 0134 to them, as it ran in production.
    for (const m of [a, b]) {
      await db.insertInto("roles").values([{ merchant_id: m.merchantId, name: "Owner", is_system: true }, { merchant_id: m.merchantId, name: "Manajer toko", is_system: false }]).execute();
    }
    const migration = readFileSync(path.join(process.cwd(), "db/migrations/0134_wa_order_manage_permission.sql"), "utf8");
    const grant = migration.slice(migration.indexOf("INSERT INTO role_permissions"));
    await sql.raw(grant).execute(db);
    const holders = await db
      .selectFrom("role_permissions as rp")
      .innerJoin("roles as r", "r.id", "rp.role_id")
      .select(["r.merchant_id", "r.name"])
      .where("rp.permission_code", "=", "wa_order.manage")
      .execute();
    expect(holders).toHaveLength(2);
    for (const m of [a, b]) expect(holders.filter((h) => h.merchant_id === m.merchantId).map((h) => h.name)).toEqual(["Owner"]);
    expect(await db.selectFrom("permissions").select("code").where("code", "=", "wa_order.manage").executeTakeFirst()).toBeDefined();
  });

  it("reads everything off for a merchant with no row", async () => {
    expect(await getWaOrderSettings(db, a.merchantId)).toEqual({ enabled: false, aiEnabled: true, tone: "santai", codePrefix: null });
  });

  it("will not switch on without a prefix, or with an unknown tone", async () => {
    await expect(saveWaOrderSettings(db, a.merchantId, { ...on, codePrefix: "" })).rejects.toMatchObject({ field: "codePrefix" });
    await expect(saveWaOrderSettings(db, a.merchantId, { ...on, tone: "gaul" })).rejects.toMatchObject({ field: "tone" });
    expect((await getWaOrderSettings(db, a.merchantId)).enabled).toBe(false);
  });

  it("saves, upper-cases the prefix and changes it again", async () => {
    await saveWaOrderSettings(db, a.merchantId, on);
    expect(await getWaOrderSettings(db, a.merchantId)).toEqual({ enabled: true, aiEnabled: true, tone: "santai", codePrefix: "NOSTRO" });
    await saveWaOrderSettings(db, a.merchantId, { ...on, aiEnabled: false, tone: "formal" });
    expect(await getWaOrderSettings(db, a.merchantId)).toMatchObject({ aiEnabled: false, tone: "formal" });
  });

  it("refuses a prefix another merchant holds, and leaves that merchant's row alone", async () => {
    await expect(saveWaOrderSettings(db, b.merchantId, on)).rejects.toMatchObject({ field: "codePrefix" });
    expect(await getWaOrderSettings(db, b.merchantId)).toMatchObject({ enabled: false, codePrefix: null });
    expect(await getWaOrderSettings(db, a.merchantId)).toMatchObject({ codePrefix: "NOSTRO" });
  });

  it("keeps staff numbers per branch and per merchant", async () => {
    await addStaffContact(db, a.merchantId, a.storeIds[0], "0812 3456 7890");
    await addStaffContact(db, a.merchantId, a.storeIds[0], "+62 812-3456-7890"); // the same number again: once
    const mine = await listStaffContacts(db, a.merchantId);
    expect(mine.find((s) => s.storeId === a.storeIds[0])?.phones).toEqual(["+6281234567890"]);
    expect(mine.map((s) => s.storeId).sort()).toEqual([...a.storeIds].sort());
    expect((await listStaffContacts(db, b.merchantId)).every((s) => s.phones.length === 0)).toBe(true);
  });

  it("will not put a number on another merchant's branch, or take one off it", async () => {
    await expect(addStaffContact(db, b.merchantId, a.storeIds[1], "0812 1111 2222")).rejects.toBeInstanceOf(WaOrderError);
    await removeStaffContact(db, b.merchantId, a.storeIds[0], "+6281234567890");
    expect((await listStaffContacts(db, a.merchantId)).find((s) => s.storeId === a.storeIds[0])?.phones).toEqual(["+6281234567890"]);
  });

  it("refuses a bad number and a sixth number on one branch", async () => {
    await expect(addStaffContact(db, a.merchantId, a.storeIds[1], "abc")).rejects.toMatchObject({ field: "phone" });
    for (let i = 0; i < MAX_STAFF_PER_STORE; i++) await addStaffContact(db, a.merchantId, a.storeIds[1], `08120000000${i}`);
    await expect(addStaffContact(db, a.merchantId, a.storeIds[1], "081299999999")).rejects.toMatchObject({ field: "phone" });
  });

  it("keeps the limit when numbers are added at the same time", async () => {
    const store = b.storeIds[0];
    const adds = await Promise.allSettled(Array.from({ length: MAX_STAFF_PER_STORE + 3 }, (_, i) => addStaffContact(db, b.merchantId, store, `08130000010${i}`)));
    expect(adds.filter((r) => r.status === "fulfilled")).toHaveLength(MAX_STAFF_PER_STORE);
    expect((await listStaffContacts(db, b.merchantId)).find((x) => x.storeId === store)?.phones).toHaveLength(MAX_STAFF_PER_STORE);
  });

  it("tells a typo (input) from a rule", async () => {
    await expect(addStaffContact(db, a.merchantId, a.storeIds[0], "abc")).rejects.toMatchObject({ kind: "input" });
    await expect(saveWaOrderSettings(db, a.merchantId, { ...on, codePrefix: "" })).rejects.toMatchObject({ kind: "rule" });
    await expect(saveWaOrderSettings(db, a.merchantId, { ...on, tone: "gaul" })).rejects.toMatchObject({ kind: "input" });
    await expect(addStaffContact(db, b.merchantId, a.storeIds[1], "0812 1111 2222")).rejects.toMatchObject({ kind: "rule" });
  });

  it("removes a number from its own branch", async () => {
    await removeStaffContact(db, a.merchantId, a.storeIds[0], "+6281234567890");
    expect((await listStaffContacts(db, a.merchantId)).find((s) => s.storeId === a.storeIds[0])?.phones).toEqual([]);
  });
});

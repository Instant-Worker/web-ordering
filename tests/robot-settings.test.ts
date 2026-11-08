import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import sharp from "sharp";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { listStoreQuotas, openQuotaRequest, parseCap, requestMoreQuota, saveStoreQuotas } = await import("@/server/robot/quota");
const { resetAiQuota } = await import("@/server/order/wa/quota-status");
const { DEFAULT_NAME, getExcludedCategoryIds, getRobotSettings, isWebEnabled, listStoreWeb, kakServiPersona, saveCharacter, saveOfferRules, saveWaEnabled, saveWebSwitches, setRobotAvatar } = await import("@/server/robot/settings");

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
    expect(await getRobotSettings(db, a.merchantId)).toEqual({ displayName: DEFAULT_NAME, avatarUrl: null, offerLevel: "off", waysOff: [], arms: { control: 0, core: 0, full: 100 }, threshold: null, waEnabled: false });
    expect(await getExcludedCategoryIds(db, a.merchantId)).toEqual([]);
    for (const s of await listStoreWeb(db, a.merchantId)) expect(s.webEnabled).toBe(false);
    expect(await isWebEnabled(db, a.merchantId, a.storeIds[0]!)).toBe(false);
    // «Panggil staf» is on until a merchant turns it off (owner decision).
    for (const s of await listStoreWeb(db, a.merchantId)) expect(s.callStaffEnabled).toBe(true);
  });

  it("keeps a trimmed name of 1 to 30 characters and refuses the rest", async () => {
    await saveCharacter(db, a.merchantId, "  Kak   Nia ");
    expect((await getRobotSettings(db, a.merchantId)).displayName).toBe("Kak Nia");
    for (const bad of ["", "   ", "x".repeat(31), null, 7, "Kak <b>", "Kak\u0007Nia"]) await expect(saveCharacter(db, a.merchantId, bad)).rejects.toMatchObject({ field: "displayName" });
    expect((await getRobotSettings(db, a.merchantId)).displayName).toBe("Kak Nia");
    await saveCharacter(db, a.merchantId, "😀".repeat(30));
    await expect(saveCharacter(db, a.merchantId, "😀".repeat(31))).rejects.toMatchObject({ field: "displayName" });
    await saveCharacter(db, a.merchantId, "Kak Nia");
    expect((await getRobotSettings(db, b.merchantId)).displayName).toBe(DEFAULT_NAME);
  });

  it("stores the avatar per merchant, replaces and removes it, deleting the old file", async () => {
    const files = new Map<string, Uint8Array>();
    const storage: ObjectStorage = {
      put: async (key, body) => void files.set(key, body),
      delete: async (key) => void files.delete(key),
      read: async () => null,
      publicUrl: (key) => `https://img.example.com/${key}`,
      keyFromUrl: () => null,
    };
    const picture = async (width: number, height: number) => new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "#c33" } }).png().toBuffer());
    expect(await kakServiPersona(db, a.merchantId)).toEqual({ name: "Kak Nia", avatarUrl: null });

    await setRobotAvatar(db, storage, a.merchantId, await picture(400, 200));
    const first = (await getRobotSettings(db, a.merchantId)).avatarUrl!;
    expect(first).toMatch(new RegExp(`^https://img.example.com/merchants/${a.merchantId}/robot/.+\\.webp$`));
    expect(await kakServiPersona(db, a.merchantId)).toEqual({ name: "Kak Nia", avatarUrl: first });
    // Cropped to a square, whatever the upload's shape.
    const stored = [...files.values()][0]!;
    expect(await sharp(stored).metadata()).toMatchObject({ width: 256, height: 256 });

    // Another merchant keeps the built-in avatar, and a name change keeps the picture.
    expect((await getRobotSettings(db, b.merchantId)).avatarUrl).toBeNull();
    await saveCharacter(db, a.merchantId, "Kak Nia");
    expect((await getRobotSettings(db, a.merchantId)).avatarUrl).toBe(first);

    await setRobotAvatar(db, storage, a.merchantId, await picture(300, 300));
    const second = (await getRobotSettings(db, a.merchantId)).avatarUrl!;
    expect(second).not.toBe(first);
    expect(files.size).toBe(1);

    // A file that is not an image changes nothing and leaves nothing in storage.
    await expect(setRobotAvatar(db, storage, a.merchantId, new Uint8Array([1, 2, 3]))).rejects.toThrow();
    expect((await getRobotSettings(db, a.merchantId)).avatarUrl).toBe(second);
    expect(files.size).toBe(1);

    await setRobotAvatar(db, storage, a.merchantId, null);
    expect((await getRobotSettings(db, a.merchantId)).avatarUrl).toBeNull();
    expect(files.size).toBe(0);

    // A merchant with no settings row yet can set one.
    await setRobotAvatar(db, storage, b.merchantId, await picture(100, 100));
    expect((await getRobotSettings(db, b.merchantId))).toMatchObject({ displayName: DEFAULT_NAME });
    expect((await getRobotSettings(db, b.merchantId)).avatarUrl).not.toBeNull();
    expect((await getRobotSettings(db, a.merchantId)).avatarUrl).toBeNull();
    await setRobotAvatar(db, storage, b.merchantId, null);
  });

  it("saves the offer level and replaces the excluded categories; the name stays", async () => {
    const [c1, c2] = [...new Set(Object.values(a.dishes).map((d) => d.categoryId))];
    await saveOfferRules(db, a.merchantId, "soft", [c1!, c2!, c1!]);
    expect(await getRobotSettings(db, a.merchantId)).toEqual({ displayName: "Kak Nia", avatarUrl: null, offerLevel: "soft", waysOff: [], arms: { control: 0, core: 0, full: 100 }, threshold: null, waEnabled: false });
    expect((await getExcludedCategoryIds(db, a.merchantId)).sort()).toEqual([c1!, c2!].sort());
    await saveOfferRules(db, a.merchantId, "active", [c2!]);
    expect(await getExcludedCategoryIds(db, a.merchantId)).toEqual([c2]);
    await saveOfferRules(db, a.merchantId, "off", []);
    expect(await getExcludedCategoryIds(db, a.merchantId)).toEqual([]);
  });

  it("keeps Kak Servi off in WhatsApp until the merchant turns it on; saving the offer rules does not turn it on, and it is the merchant's own", async () => {
    expect((await getRobotSettings(db, b.merchantId)).waEnabled).toBe(false);
    await saveWaEnabled(db, b.merchantId, true);
    expect((await getRobotSettings(db, b.merchantId)).waEnabled).toBe(true);
    await saveOfferRules(db, b.merchantId, "soft", []);
    expect(await getRobotSettings(db, b.merchantId)).toMatchObject({ waEnabled: true, offerLevel: "soft" });
    expect((await getRobotSettings(db, a.merchantId)).waEnabled).toBe(false);
    await saveWaEnabled(db, b.merchantId, false);
    expect((await getRobotSettings(db, b.merchantId)).waEnabled).toBe(false);
  });

  it("refuses an unknown level and a category of another merchant, and changes nothing", async () => {
    const own = Object.values(a.dishes)[0]!.categoryId;
    const other = Object.values(b.dishes)[0]!.categoryId;
    await saveOfferRules(db, a.merchantId, "soft", [own]);
    await expect(saveOfferRules(db, a.merchantId, "loud", [])).rejects.toMatchObject({ field: "offerLevel" });
    await expect(saveOfferRules(db, a.merchantId, "active", [own, other])).rejects.toThrow("Kategori tidak ditemukan.");
    expect(await getRobotSettings(db, a.merchantId)).toMatchObject({ offerLevel: "soft", waysOff: [], arms: { control: 0, core: 0, full: 100 } });
    expect(await getExcludedCategoryIds(db, a.merchantId)).toEqual([own]);
    expect(await getExcludedCategoryIds(db, b.merchantId)).toEqual([]);
  });

  it("keeps a switch for favourite and newdish: ticked by default when saving all ways, off when left unticked (ROB-05f)", async () => {
    await saveOfferRules(db, a.merchantId, "active", []);
    expect((await getRobotSettings(db, a.merchantId)).waysOff).toEqual([]);
    await saveOfferRules(db, a.merchantId, "active", [], ["complement", "newdish"]);
    expect((await getRobotSettings(db, a.merchantId)).waysOff).toEqual(["together", "context", "bundle", "upsize", "threshold", "headcount", "favourite"]);
    await saveOfferRules(db, a.merchantId, "soft", []);
  });

  it("switches the web chat per branch, and ignores branches that are not the merchant's", async () => {
    const [s1, s2] = a.storeIds;
    await saveWebSwitches(db, a.merchantId, new Set([s1!, b.storeIds[0]!]), new Set([s1!]));
    expect(await isWebEnabled(db, a.merchantId, s1!)).toBe(true);
    expect(await isWebEnabled(db, a.merchantId, s2!)).toBe(false);
    expect((await listStoreWeb(db, a.merchantId)).filter((s) => s.webEnabled).map((s) => s.storeId)).toEqual([s1]);
    expect((await listStoreWeb(db, a.merchantId)).filter((s) => s.callStaffEnabled).map((s) => s.storeId)).toEqual([s1]);
    expect(await isWebEnabled(db, b.merchantId, b.storeIds[0]!)).toBe(false);
    expect(await db.selectFrom("robot_store_settings").select("store_id").where("merchant_id", "=", b.merchantId).execute()).toEqual([]);
    await saveWebSwitches(db, a.merchantId, new Set(), new Set());
    expect((await listStoreWeb(db, a.merchantId)).every((s) => !s.webEnabled && !s.callStaffEnabled)).toBe(true);
  });

  it("reads whether a table can send the call «Panggil staf» makes, from the branch's dine-in channel, and only for its own merchant", async () => {
    const [s1, s2] = a.storeIds;
    const channel = (storeId: string, values: { dine_in_mode: string | null; call_waiter_enabled: boolean }) =>
      db
        .insertInto("store_channels")
        .values({ store_id: storeId, channel: "dine_in", is_enabled: true, payment_timing: "pay_at_counter", ...values })
        .onConflict((oc) => oc.columns(["store_id", "channel"]).doUpdateSet(values))
        .execute();
    const call = async () => Object.fromEntries((await listStoreWeb(db, a.merchantId)).map((s) => [s.storeId, s.tableCall]));
    // No dine-in channel row: the branch does not take dine in yet.
    expect(await call()).toEqual({ [s1!]: "no_channel", [s2!]: "no_channel" });
    await channel(s1!, { dine_in_mode: "table_qr", call_waiter_enabled: true });
    await channel(s2!, { dine_in_mode: "counter", call_waiter_enabled: true });
    expect(await call()).toEqual({ [s1!]: "ready", [s2!]: "mode" });
    await channel(s1!, { dine_in_mode: null, call_waiter_enabled: false });
    expect((await call())[s1!]).toBe("service");
    // Another merchant's channels never show here.
    await channel(b.storeIds[0]!, { dine_in_mode: "table_qr", call_waiter_enabled: true });
    expect(Object.keys(await call()).sort()).toEqual([...a.storeIds].sort());
  });

  it("divides the merchant total into caps that never pass it, for the merchant's own branches only", async () => {
    const [s1, s2] = a.storeIds;
    expect((await listStoreQuotas(db, a.merchantId)).map((s) => [s.used, s.cap])).toEqual([[0, null], [0, null]]);
    await saveStoreQuotas(db, a.merchantId, new Map([[s1!, 3000], [s2!, 2000]]));
    expect((await listStoreQuotas(db, a.merchantId)).map((s) => s.cap).sort()).toEqual([2000, 3000]);
    await expect(saveStoreQuotas(db, a.merchantId, new Map([[s1!, 3001]]))).rejects.toThrow("melebihi kuota merchant");
    await expect(saveStoreQuotas(db, a.merchantId, new Map([[b.storeIds[0]!, 10]]))).rejects.toThrow("Cabang tidak ditemukan.");
    expect(await db.selectFrom("robot_quota_store").select("store_id").where("merchant_id", "=", b.merchantId).execute()).toEqual([]);
    await saveStoreQuotas(db, a.merchantId, new Map([[s1!, null], [s2!, null]]));
    expect((await listStoreQuotas(db, a.merchantId)).every((s) => s.cap === null)).toBe(true);
  });

  it("leaves a deactivated branch's cap out of the sum", async () => {
    const [s1, s2] = b.storeIds;
    await saveStoreQuotas(db, b.merchantId, new Map([[s1!, 4000], [s2!, 900]]));
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", s1!).execute();
    await saveStoreQuotas(db, b.merchantId, new Map([[s2!, 4500]]));
    expect((await listStoreQuotas(db, b.merchantId)).map((s) => s.cap)).toEqual([4500]);
    await db.updateTable("stores").set({ is_active: true }).where("id", "=", s1!).execute();
    await saveStoreQuotas(db, b.merchantId, new Map([[s1!, null], [s2!, null]]));
  });

  it("reads a cap from the form: empty clears, digits only", () => {
    expect(parseCap("")).toBeNull();
    expect(parseCap(" 1.500 ")).toBe(1500);
    expect(parseCap("0")).toBe(0);
    for (const bad of ["-1", "1e3", "abc", "1000001", 5]) expect(() => parseCap(bad)).toThrow();
  });

  it("keeps one open request for more quota and closes it when a Servana admin resets", async () => {
    expect(await openQuotaRequest(db, a.merchantId)).toBeNull();
    await requestMoreQuota(db, a.merchantId);
    const first = await openQuotaRequest(db, a.merchantId);
    expect(first).not.toBeNull();
    await requestMoreQuota(db, a.merchantId);
    expect(await db.selectFrom("robot_quota_requests").select("id").where("merchant_id", "=", a.merchantId).execute()).toHaveLength(1);
    expect(await openQuotaRequest(db, b.merchantId)).toBeNull();
    const admin = (await db.insertInto("users").values({ email: "admin.robot@servana.test", full_name: "Admin" }).returning("id").executeTakeFirstOrThrow()).id;
    await resetAiQuota(db, admin, a.merchantId, 8000);
    expect(await openQuotaRequest(db, a.merchantId)).toBeNull();
    // The reset empties the branches' counts too, and keeps their caps.
    await db.insertInto("robot_quota_store").values({ merchant_id: a.merchantId, store_id: a.storeIds[0]!, channel: "wa", period_start: "2026-11-01" as never, quota: 2, used: 2 }).onConflict((oc) => oc.columns(["merchant_id", "store_id", "channel"]).doUpdateSet({ quota: 2, used: 2 })).execute();
    await resetAiQuota(db, admin, a.merchantId, null);
    expect((await listStoreQuotas(db, a.merchantId)).find((x) => x.storeId === a.storeIds[0])).toMatchObject({ used: 0, cap: 2 });
    await requestMoreQuota(db, a.merchantId);
    expect(await openQuotaRequest(db, a.merchantId)).not.toBeNull();
  });
});

import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { listStoreQuotas, openQuotaRequest, requestMoreQuota, saveStoreQuotas } = await import("@/server/robot/quota");
const { adjustWebQuota, chargeWebReply, getWebQuotaStatus, parseReason } = await import("@/server/robot/web-quota");
const { QuotaResetError, parseQuota, resetAiQuota } = await import("@/server/order/wa/quota-status");

/*
 * The web quota in Studio and the platform console (ROB-01e, ADR-107): the pool and the per-branch caps of channel
 * 'web', apart from WhatsApp, and the raise or reset by a Servana admin. Runs only with a disposable database:
 * TEST_DATABASE_URL=postgres://... npm test
 */
describe("the reason a Servana admin gives", () => {
  it("is required and at most 500 characters", () => {
    expect(parseReason("  Pesta akhir tahun  ")).toBe("Pesta akhir tahun");
    for (const bad of ["", "   ", null, 5, "x".repeat(501)]) expect(() => parseReason(bad)).toThrow(QuotaResetError);
  });

  it("names the form field each message belongs to; a message about nothing in particular names none", async () => {
    expect(() => parseReason("")).toThrow(expect.objectContaining({ field: "reason" }));
    expect(() => parseQuota("abc")).toThrow(expect.objectContaining({ field: "quota" }));
    // Neither a raise nor a reset: the message is about the whole form, so the quota field must not carry it.
    await expect(adjustWebQuota({} as never, "admin", "m", { quota: null, resetUsed: false, reason: "x" })).rejects.toMatchObject({ field: undefined });
  });
});

describe.skipIf(!testDatabaseUrl)("web quota in Studio and the console against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  let admin = "";
  const NOV = new Date("2026-11-10T05:00:00Z");
  const pool = (merchant: string) => db.selectFrom("robot_web_quota").selectAll().where("merchant_id", "=", merchant).executeTakeFirstOrThrow();
  const setPool = (merchant: string, used: number, period = "2026-11-01", quota = 5000) =>
    sql`INSERT INTO robot_web_quota (merchant_id, period_start, quota, used) VALUES (${merchant}, ${period}::date, ${quota}, ${used})
        ON CONFLICT (merchant_id) DO UPDATE SET period_start = ${period}::date, quota = ${quota}, used = ${used}`.execute(db);
  const branch = (merchant: string, store: string, channel: "wa" | "web", used: number, quota: number | null) =>
    db
      .insertInto("robot_quota_store")
      .values({ merchant_id: merchant, store_id: store, channel, period_start: "2026-11-01" as never, quota, used })
      .onConflict((oc) => oc.columns(["merchant_id", "store_id", "channel"]).doUpdateSet({ quota, used }))
      .execute();
  const audit = (merchant: string) => db.selectFrom("platform_audit_log").select(["actor_user_id", "detail"]).where("action", "=", "web_ai_quota_adjusted").where("merchant_id", "=", merchant).execute();

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "webq-a");
    b = await seedMerchant(db, "webq-b");
    admin = (await db.insertInto("users").values({ email: "admin.webq@servana.test", full_name: "Admin" }).returning("id").executeTakeFirstOrThrow()).id;
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("reads a merchant with no row as full, the three states, and an earlier month as unused", async () => {
    expect(await getWebQuotaStatus(db, a.merchantId, NOV)).toEqual({ quota: 5000, used: 0, remaining: 5000, percent: 0, state: "ok", resetsOn: "2026-12-01" });
    await setPool(a.merchantId, 4100);
    expect(await getWebQuotaStatus(db, a.merchantId, NOV)).toMatchObject({ used: 4100, remaining: 900, percent: 82, state: "near" });
    await setPool(a.merchantId, 5000);
    expect(await getWebQuotaStatus(db, a.merchantId, NOV)).toMatchObject({ remaining: 0, percent: 100, state: "out" });
    expect(await getWebQuotaStatus(db, a.merchantId, new Date("2026-11-30T17:00:00Z"))).toMatchObject({ used: 0, state: "ok" });
    expect((await pool(a.merchantId)).used).toBe(5000); // reading wrote nothing
    expect(await getWebQuotaStatus(db, b.merchantId, NOV)).toMatchObject({ used: 0 });
  });

  it("lists and caps the branches of each channel apart, against the pool of that channel", async () => {
    const [s1, s2] = a.storeIds;
    await saveStoreQuotas(db, a.merchantId, new Map([[s1!, 3000]]), "wa", NOV);
    await saveStoreQuotas(db, a.merchantId, new Map([[s1!, 4000], [s2!, 1000]]), "web", NOV);
    expect((await listStoreQuotas(db, a.merchantId, "wa", NOV)).find((s) => s.storeId === s1)?.cap).toBe(3000);
    expect((await listStoreQuotas(db, a.merchantId, "web", NOV)).find((s) => s.storeId === s1)?.cap).toBe(4000);
    await expect(saveStoreQuotas(db, a.merchantId, new Map([[s2!, 1001]]), "web", NOV)).rejects.toThrow("melebihi kuota merchant (5.000)");
    // The pool a Servana admin raised is the pool the caps divide.
    await adjustWebQuota(db, admin, a.merchantId, { quota: 8000, resetUsed: false, reason: "tambah" }, NOV);
    await saveStoreQuotas(db, a.merchantId, new Map([[s2!, 4000]]), "web", NOV);
    await expect(saveStoreQuotas(db, a.merchantId, new Map([[b.storeIds[0]!, 10]]), "web", NOV)).rejects.toThrow("Cabang tidak ditemukan.");
    expect(await db.selectFrom("robot_quota_store").select("store_id").where("merchant_id", "=", b.merchantId).execute()).toEqual([]);
  });

  it("keeps the web and WhatsApp requests apart", async () => {
    await requestMoreQuota(db, a.merchantId, "web", NOV);
    await requestMoreQuota(db, a.merchantId, "web", NOV);
    expect(await db.selectFrom("robot_quota_requests").select("id").where("merchant_id", "=", a.merchantId).where("channel", "=", "web").execute()).toHaveLength(1);
    expect(await openQuotaRequest(db, a.merchantId)).toBeNull();
    expect(await openQuotaRequest(db, b.merchantId, "web")).toBeNull();
    // A WhatsApp reset does not answer the web request.
    await resetAiQuota(db, admin, a.merchantId, null, NOV);
    expect(await openQuotaRequest(db, a.merchantId, "web")).not.toBeNull();
  });

  it("raises the pool alone: the count stays, the branches stay, the request closes, the reason is audited", async () => {
    await setPool(a.merchantId, 5000, "2026-11-01", 5000);
    await branch(a.merchantId, a.storeIds[0]!, "web", 4000, 4000);
    const result = await adjustWebQuota(db, admin, a.merchantId, { quota: 9000, resetUsed: false, reason: "Kampanye akhir tahun" }, NOV);
    expect(result).toEqual({ usedBefore: 5000, quotaBefore: 5000, quotaAfter: 9000 });
    expect(await pool(a.merchantId)).toMatchObject({ quota: 9000, used: 5000 });
    expect((await listStoreQuotas(db, a.merchantId, "web", NOV)).find((s) => s.storeId === a.storeIds[0])).toMatchObject({ used: 4000, cap: 4000 });
    expect(await openQuotaRequest(db, a.merchantId, "web")).toBeNull();
    const [row] = (await audit(a.merchantId)).slice(-1);
    expect(row.actor_user_id).toBe(admin);
    expect(row.detail).toMatchObject({ quotaBefore: 5000, quotaAfter: 9000, resetUsed: false, reason: "Kampanye akhir tahun" });
  });

  it("resets the count of the pool and of every branch, keeps the caps, and lets the next charge through", async () => {
    await setPool(a.merchantId, 5000, "2026-11-01", 5000);
    await branch(a.merchantId, a.storeIds[0]!, "web", 4000, 4000);
    await branch(a.merchantId, a.storeIds[0]!, "wa", 7, 3000);
    expect(await chargeWebReply(db, a.merchantId, a.storeIds[0]!, NOV)).toBeNull();
    await adjustWebQuota(db, admin, a.merchantId, { quota: null, resetUsed: true, reason: "Pool habis tengah bulan" }, NOV);
    expect(await pool(a.merchantId)).toMatchObject({ quota: 5000, used: 0 });
    expect((await listStoreQuotas(db, a.merchantId, "web", NOV)).find((s) => s.storeId === a.storeIds[0])).toMatchObject({ used: 0, cap: 4000 });
    expect((await listStoreQuotas(db, a.merchantId, "wa", NOV)).find((s) => s.storeId === a.storeIds[0])).toMatchObject({ used: 7, cap: 3000 });
    expect(await chargeWebReply(db, a.merchantId, a.storeIds[0]!, NOV)).toBe("2026-11-01");
  });

  it("changes nothing for another merchant, and writes nothing when it is refused", async () => {
    await setPool(b.merchantId, 123);
    const before = (await audit(a.merchantId)).length;
    await adjustWebQuota(db, admin, a.merchantId, { quota: null, resetUsed: true, reason: "x" }, NOV);
    expect(await pool(b.merchantId)).toMatchObject({ used: 123, quota: 5000 });
    expect(await audit(b.merchantId)).toHaveLength(0);
    expect(await audit(a.merchantId)).toHaveLength(before + 1);
    await expect(adjustWebQuota(db, admin, a.merchantId, { quota: null, resetUsed: false, reason: "x" }, NOV)).rejects.toBeInstanceOf(QuotaResetError);
    await expect(adjustWebQuota(db, admin, "4e0d0000-0000-4000-8000-0000000000ff", { quota: 1, resetUsed: true, reason: "x" }, NOV)).rejects.toBeInstanceOf(QuotaResetError);
    expect(await audit(a.merchantId)).toHaveLength(before + 1);
  });

  it("keeps the branch caps within the pool, as saving the caps does: the pool may not go below them, and a branch that is off does not count", async () => {
    const [s1, s2] = b.storeIds;
    await setPool(b.merchantId, 10, "2026-11-01", 5000);
    await branch(b.merchantId, s1!, "web", 0, 3000);
    await branch(b.merchantId, s2!, "web", 0, 1000);
    const before = (await audit(b.merchantId)).length;
    const refused = await adjustWebQuota(db, admin, b.merchantId, { quota: 3999, resetUsed: true, reason: "turun" }, NOV).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(QuotaResetError);
    expect((refused as Error).message).toContain("Jumlah batas cabang (4.000) melebihi kuota baru (3.999)");
    expect((refused as InstanceType<typeof QuotaResetError>).field).toBe("quota");
    // Nothing moved, not even the reset that was asked for with it.
    expect(await pool(b.merchantId)).toMatchObject({ quota: 5000, used: 10 });
    expect(await audit(b.merchantId)).toHaveLength(before);
    await adjustWebQuota(db, admin, b.merchantId, { quota: 4000, resetUsed: false, reason: "pas" }, NOV);
    expect(await pool(b.merchantId)).toMatchObject({ quota: 4000 });
    // The WhatsApp caps are another pool; a branch that is switched off is not listed in the tab and does not count.
    await branch(b.merchantId, s1!, "wa", 0, 9000);
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", s2!).execute();
    await adjustWebQuota(db, admin, b.merchantId, { quota: 3000, resetUsed: false, reason: "tanpa cabang mati" }, NOV);
    expect(await pool(b.merchantId)).toMatchObject({ quota: 3000 });
    await db.updateTable("stores").set({ is_active: true }).where("id", "=", s2!).execute();
  });

  it("brings a row of an earlier month into this one", async () => {
    await setPool(b.merchantId, 300, "2026-10-01");
    await adjustWebQuota(db, admin, b.merchantId, { quota: 6000, resetUsed: false, reason: "naik" }, NOV);
    expect(await getWebQuotaStatus(db, b.merchantId, NOV)).toMatchObject({ quota: 6000, used: 0, state: "ok" });
    const period = await sql<{ p: string }>`SELECT to_char(period_start, 'YYYY-MM-DD') AS p FROM robot_web_quota WHERE merchant_id = ${b.merchantId}`.execute(db);
    expect(period.rows[0].p).toBe("2026-11-01");
  });
});

import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { getQuotaStatus, parseQuota, quotaState, resetAiQuota, QuotaResetError } = await import("@/server/order/wa/quota-status");
const { dayMonth } = await import("@/app/admin/(app)/m/[merchant]/kak-servi/QuotaCard");

/*
 * Order by WhatsApp, part d2 (ADR-090, #764): the quota as Studio shows it and the reset a Servana admin makes.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
describe("quota states and words", () => {
  it("is near at 80 percent used and out at all of it", () => {
    expect(quotaState(3999, 5000)).toBe("ok");
    expect(quotaState(4000, 5000)).toBe("near");
    expect(quotaState(4999, 5000)).toBe("near");
    expect(quotaState(5000, 5000)).toBe("out");
    expect(quotaState(0, 0)).toBe("out");
  });
  it("reads the quota a Servana admin types", () => {
    expect(parseQuota("")).toBeNull();
    expect(parseQuota("7.500")).toBe(7500);
    for (const bad of ["abc", "-1", "1.5e3", "1000001", "12345678"]) expect(() => parseQuota(bad)).toThrow(QuotaResetError);
  });
  it("names the day the quota is full again", () => {
    expect(dayMonth("2026-12-01")).toBe("1 Des");
    expect(dayMonth("2026-02-01")).toBe("1 Feb");
  });
});

describe.skipIf(!testDatabaseUrl)("quota status and reset against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  let admin = "";
  const NOV = new Date("2026-11-10T05:00:00Z");
  const events = (merchant: string) => db.selectFrom("wa_ai_quota_events").selectAll().where("merchant_id", "=", merchant).where("kind", "=", "admin_reset").execute();
  const row = (merchant: string) => db.selectFrom("wa_ai_quota").selectAll().where("merchant_id", "=", merchant).executeTakeFirstOrThrow();
  const set = (merchant: string, used: number, period = "2026-11-01", quota = 5000) =>
    sql`INSERT INTO wa_ai_quota (merchant_id, period_start, quota, used, warned_at) VALUES (${merchant}, ${period}::date, ${quota}, ${used}, now())
        ON CONFLICT (merchant_id) DO UPDATE SET period_start = ${period}::date, quota = ${quota}, used = ${used}, warned_at = now()`.execute(db);

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "kuota-a");
    b = await seedMerchant(db, "kuota-b");
    admin = (await db.insertInto("users").values({ email: "admin.kuota@servana.test", full_name: "Admin" }).returning("id").executeTakeFirstOrThrow()).id;
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("reads a merchant with no row as full", async () => {
    expect(await getQuotaStatus(db, a.merchantId, NOV)).toEqual({ quota: 5000, used: 0, remaining: 5000, percent: 0, state: "ok", resetsOn: "2026-12-01" });
  });

  it("reads the three states, and a row of an earlier month as unused", async () => {
    await set(a.merchantId, 4100);
    expect(await getQuotaStatus(db, a.merchantId, NOV)).toMatchObject({ used: 4100, remaining: 900, percent: 82, state: "near" });
    await set(a.merchantId, 5000);
    expect(await getQuotaStatus(db, a.merchantId, NOV)).toMatchObject({ remaining: 0, percent: 100, state: "out" });
    expect(await getQuotaStatus(db, a.merchantId, new Date("2026-11-30T17:00:00Z"))).toMatchObject({ used: 0, state: "ok", resetsOn: "2027-01-01" });
    expect((await row(a.merchantId)).used).toBe(5000); // reading wrote nothing
  });

  it("resets: used to zero, notice open again, one event, only this merchant", async () => {
    await set(a.merchantId, 4100);
    await set(b.merchantId, 4100);
        expect(await resetAiQuota(db, admin, a.merchantId, null, NOV)).toEqual({ usedBefore: 4100, quotaBefore: 5000, quotaAfter: 5000 });
    expect(await row(a.merchantId)).toMatchObject({ used: 0, quota: 5000, warned_at: null, reset_seq: 1 });
    const [event] = await events(a.merchantId);
    expect(event).toMatchObject({ kind: "admin_reset", used: 4100, quota: 5000, reset_seq: 1, actor_id: admin });
    expect(await row(b.merchantId)).toMatchObject({ used: 4100, reset_seq: 0 });
    expect(await events(b.merchantId)).toHaveLength(0);
  });

  it("sets a new quota, resets twice, and keeps every event", async () => {
    await resetAiQuota(db, admin, a.merchantId, 8000, NOV);
    expect(await row(a.merchantId)).toMatchObject({ quota: 8000, reset_seq: 2 });
    expect((await events(a.merchantId)).map((e) => e.reset_seq).sort()).toEqual([1, 2]);
  });

  it("writes the platform audit row in the same transaction as the reset", async () => {
    const audit = await db.selectFrom("platform_audit_log").select(["merchant_id", "detail"]).where("action", "=", "wa_ai_quota_reset").where("merchant_id", "=", a.merchantId).execute();
    expect(audit).toHaveLength(2); // one per reset above
    expect(audit[0].detail).toMatchObject({ quotaAfter: 5000 });
  });

  it("writes no event when the reset fails", async () => {
    await expect(resetAiQuota(db, admin, "4e0d0000-0000-4000-8000-0000000000ff", null, NOV)).rejects.toBeInstanceOf(QuotaResetError);
    expect(await events("4e0d0000-0000-4000-8000-0000000000ff")).toHaveLength(0);
  });

  it("brings a row of an earlier month into this one", async () => {
    await set(b.merchantId, 300, "2026-10-01");
    await resetAiQuota(db, admin, b.merchantId, null, NOV);
    expect(await row(b.merchantId)).toMatchObject({ used: 0 });
    const period = await sql<{ p: string }>`SELECT to_char(period_start, 'YYYY-MM-DD') AS p FROM wa_ai_quota WHERE merchant_id = ${b.merchantId}`.execute(db);
    expect(period.rows[0].p).toBe("2026-11-01");
    expect(await getQuotaStatus(db, b.merchantId, NOV)).toMatchObject({ used: 0, state: "ok" });
  });
});

import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const { PLATFORM_SETTINGS, SettingError, changeSetting, displaySetting, getSetting, parseSettingValue, settingsFor, settingsVisibleTo } = await import("@/server/platform/settings");
const { getWebQuotaStatus, chargeWebReply } = await import("@/server/robot/web-quota");

describe("displaySetting", () => {
  it("shows a rate as a percent and a quota as the number, matching what parseSettingValue reads", () => {
    expect(displaySetting("commission_default_bps", 200)).toBe("2");
    expect(displaySetting("commission_default_bps", 150)).toBe("1,5");
    expect(displaySetting("web_ai_quota_default", 5000)).toBe("5000");
    expect(parseSettingValue("commission_default_bps", displaySetting("commission_default_bps", 150))).toBe(150);
  });
});

describe("settingsVisibleTo", () => {
  const all = (Object.keys(PLATFORM_SETTINGS) as (keyof typeof PLATFORM_SETTINGS)[]).map((key) => ({ key }));

  it("hides the commission rate and its cap from a role that may not read the rate", () => {
    expect(settingsVisibleTo(all, false).map((s) => s.key)).toEqual(["wa_ai_quota_default", "web_ai_quota_default"]);
  });

  it("shows every setting to a role that may", () => {
    expect(settingsVisibleTo(all, true)).toHaveLength(all.length);
  });
});

describe("settingsFor", () => {
  const all = (Object.keys(PLATFORM_SETTINGS) as (keyof typeof PLATFORM_SETTINGS)[]).map((key) => ({ key }));
  const keys = (rows: { key: string }[]) => rows.map((r) => r.key);

  it("gives finance the commission terms to read and nothing else", () => {
    const rows = settingsFor(all, { manage: false, seeRate: true, approve: false });
    expect(keys(rows)).toEqual(["commission_default_bps", "commission_cap_bps"]);
    expect(rows.every((r) => !r.editable)).toBe(true);
  });

  it("lets the owner edit everything and the admin edit the quotas only", () => {
    expect(settingsFor(all, { manage: true, seeRate: true, approve: true }).every((r) => r.editable)).toBe(true);
    const admin = settingsFor(all, { manage: true, seeRate: false, approve: false });
    expect(keys(admin)).toEqual(["wa_ai_quota_default", "web_ai_quota_default"]);
    expect(admin.every((r) => r.editable)).toBe(true);
  });

  it("shows support nothing", () => {
    expect(settingsFor(all, { manage: false, seeRate: false, approve: false })).toEqual([]);
  });
});

describe("parseSettingValue", () => {
  it("takes a whole number in range and refuses the rest", () => {
    expect(parseSettingValue("web_ai_quota_default", " 7000 ")).toBe(7000);
    for (const bad of ["", "1.5", "-1", "abc", "2000000"]) expect(() => parseSettingValue("web_ai_quota_default", bad)).toThrow(SettingError);
    expect(() => parseSettingValue("commission_default_bps", "11")).toThrow(SettingError);
    expect(parseSettingValue("commission_default_bps", "1,5")).toBe(150);
    expect(parseSettingValue("commission_default_bps", "2")).toBe(200);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("platform settings against PostgreSQL", () => {
  let db: Kysely<DB>;
  let adminId: string;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const made = await createMerchantAccount(db, { businessName: "Kopi Satu", fullName: "A", email: "a@satu.test", password: "pemilik-rahasia-1" });
    if (!made.ok) throw new Error("sign-up failed");
    adminId = made.userId;
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("uses the default until changed, keeps history, and resets to the default", async () => {
    expect(await getSetting(db, "web_ai_quota_default")).toBe(PLATFORM_SETTINGS.web_ai_quota_default.default);
    await changeSetting(db, adminId, "web_ai_quota_default", 7000);
    expect(await getSetting(db, "web_ai_quota_default")).toBe(7000);
    await changeSetting(db, adminId, "web_ai_quota_default", null);
    expect(await getSetting(db, "web_ai_quota_default")).toBe(5000);
    const history = await db.selectFrom("platform_settings_history").select(["old_value", "new_value"]).where("key", "=", "web_ai_quota_default").orderBy("id").execute();
    expect(history).toEqual([
      { old_value: null, new_value: 7000 },
      { old_value: 7000, new_value: null },
    ]);
    const audit = await db.selectFrom("platform_audit_log").select("id").where("action", "=", "platform_setting_changed").execute();
    expect(audit).toHaveLength(2);
  });

  it("keeps the commission default under the cap", async () => {
    await expect(changeSetting(db, adminId, "commission_default_bps", 1500)).rejects.toThrow(SettingError);
    await changeSetting(db, adminId, "commission_cap_bps", 500);
    await expect(changeSetting(db, adminId, "commission_default_bps", 600)).rejects.toThrow(SettingError);
    await expect(changeSetting(db, adminId, "commission_cap_bps", 100)).rejects.toThrow(SettingError);
  });

  it("gives a merchant without a quota the current default, and leaves existing quotas alone", async () => {
    const merchant = await db.selectFrom("merchants").select("id").executeTakeFirstOrThrow();
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchant.id).executeTakeFirstOrThrow();
    await changeSetting(db, adminId, "web_ai_quota_default", 123);
    expect((await getWebQuotaStatus(db, merchant.id)).quota).toBe(123);
    await chargeWebReply(db, merchant.id, store.id, new Date());
    await changeSetting(db, adminId, "web_ai_quota_default", 9000);
    expect((await getWebQuotaStatus(db, merchant.id)).quota).toBe(123);
  });
});

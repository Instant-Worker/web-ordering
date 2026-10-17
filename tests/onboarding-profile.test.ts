import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import {
  ProfileError,
  getBusinessProfile,
  hideSetupCard,
  setupCardHiddenAt,
  menuViewFor,
  parseBusinessProfile,
  saveBusinessProfile,
} from "@/server/onboarding/profile";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const answers = (patch: Partial<Record<string, unknown>> = {}) => ({
  businessType: "cafe",
  storeBand: "2-5",
  guestChannels: ["table_qr", "takeaway"],
  firstStoreName: "  Bogor   Pajajaran ",
  ...patch,
});

describe("parsing 'Ceritakan usaha'", () => {
  it("keeps known answers in a fixed order and tidies the store name", () => {
    expect(parseBusinessProfile(answers({ guestChannels: ["takeaway", "table_qr", "takeaway"] }))).toEqual({
      businessType: "cafe",
      storeBand: "2-5",
      guestChannels: ["table_qr", "takeaway"],
      firstStoreName: "Bogor Pajajaran",
    });
  });

  it.each([
    [{ businessType: "bar" }, /jenis usaha/],
    [{ storeBand: "100" }, /jumlah cabang/],
    [{ guestChannels: [] }, /minimal satu/],
    [{ guestChannels: ["drone"] }, /tidak dikenal/],
    [{ guestChannels: ["counter_only", "table_qr"] }, /kasir saja/],
    [{ firstStoreName: "   " }, /nama cabang/],
    [{ firstStoreName: "a".repeat(121) }, /maksimal 120/],
  ])("refuses %j", (patch, message) => {
    expect(() => parseBusinessProfile(answers(patch))).toThrow(ProfileError);
    expect(() => parseBusinessProfile(answers(patch))).toThrow(message);
  });

  it("opens the menu editor as a table above 5 stores", () => {
    expect(["1", "2-5", "6-20", "21+"].map((band) => menuViewFor(band as never))).toEqual(["cards", "cards", "table", "table"]);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("saving 'Ceritakan usaha' against PostgreSQL", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let otherId: string;
  let membershipId: string;

  const storeRow = (id: string) =>
    db
      .selectFrom("stores as s")
      .innerJoin("store_channels as sc", (j) => j.onRef("sc.store_id", "=", "s.id").on("sc.channel", "=", "dine_in"))
      .select(["s.name", "s.code", "sc.dine_in_mode"])
      .where("s.merchant_id", "=", id)
      .executeTakeFirstOrThrow();
  const mode = async (id: string) =>
    (await db.selectFrom("merchant_settings").select("web_ordering_mode").where("merchant_id", "=", id).executeTakeFirstOrThrow()).web_ordering_mode;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const signup = async (email: string, businessName: string) => {
      const result = await createMerchantAccount(db, { businessName, fullName: "Sari", email, password: "password-sari-1" });
      if (!result.ok) throw new Error("sign-up failed");
      return result.merchantId;
    };
    merchantId = await signup("sari@ayam.test", "Ayam Krispi Sari");
    otherId = await signup("lain@kopi.test", "Kopi Lain");
    membershipId = (await db.selectFrom("memberships").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow()).id;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("renames the first store, keeps the answers and changes only this merchant", async () => {
    expect(await getBusinessProfile(db, merchantId)).toBeNull();
    expect((await storeRow(merchantId)).name).toBe("Ayam Krispi Sari");
    const now = new Date("2026-10-17T03:00:00Z");
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ storeBand: "6-20" })), now);

    expect(await storeRow(merchantId)).toEqual({ name: "Bogor Pajajaran", code: "UTAMA", dine_in_mode: "table_qr" });
    expect(await getBusinessProfile(db, merchantId)).toEqual({
      businessType: "cafe",
      storeBand: "6-20",
      guestChannels: ["table_qr", "takeaway"],
      menuView: "table",
      answeredAt: now.toISOString(),
    });
    expect(await mode(merchantId)).toBe("order");
    expect((await storeRow(otherId)).name).toBe("Kopi Lain");
    expect(await getBusinessProfile(db, otherId)).toBeNull();
  });

  it("saving again overwrites, keeps the first answer time and other settings", async () => {
    const before = (await getBusinessProfile(db, merchantId))!;
    await db
      .updateTable("merchant_settings")
      .set({ extra: JSON.stringify({ theme: { primary: "#123456" }, onboarding: before }) })
      .where("merchant_id", "=", merchantId)
      .execute();
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile(answers({ guestChannels: ["counter_only"], firstStoreName: "Bogor Pajajaran" })));
    const after = (await getBusinessProfile(db, merchantId))!;
    expect(after).toMatchObject({ guestChannels: ["counter_only"], answeredAt: before.answeredAt });
    // Counter-only: guests read the menu but cannot order, and dine-in is taken at the counter.
    expect(await mode(merchantId)).toBe("view_only");
    expect((await storeRow(merchantId)).dine_in_mode).toBe("counter");
    const extra = (await db.selectFrom("merchant_settings").select("extra").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow()).extra as Record<string, unknown>;
    expect(extra.theme).toEqual({ primary: "#123456" });
    const audits = await db.selectFrom("settings_audit_log").select("table_name").where("merchant_id", "=", merchantId).execute();
    expect(audits.filter((a) => a.table_name === "stores")).toHaveLength(1);
  });

  it("refuses staff limited to some stores", async () => {
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow();
    const user = await db.insertInto("users").values({ email: "kasir@ayam.test", full_name: "Kasir" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.selectFrom("roles").select("id").where("merchant_id", "=", merchantId).where("name", "=", "Owner").executeTakeFirstOrThrow();
    const limited = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ membership_id: limited.id, merchant_id: merchantId, store_id: store.id }).execute();
    await expect(saveBusinessProfile(db, { merchantId, membershipId: limited.id }, parseBusinessProfile(answers({ firstStoreName: "Diganti" })))).rejects.toThrow(/cabang tertentu/);
    expect((await storeRow(merchantId)).name).toBe("Bogor Pajajaran");
  });

  it("hides the card once, with or without answers, and only for this merchant", async () => {
    // otherId never answered "Ceritakan usaha", like a merchant that signed up before it existed.
    expect(await getBusinessProfile(db, otherId)).toBeNull();
    const at = new Date("2026-10-18T00:00:00Z");
    await hideSetupCard(db, otherId, at);
    await hideSetupCard(db, otherId, new Date("2026-10-19T00:00:00Z"));
    expect(await setupCardHiddenAt(db, otherId)).toBe(at.toISOString());
    expect(await setupCardHiddenAt(db, merchantId)).toBeNull();
    expect(await getBusinessProfile(db, otherId)).toBeNull();
  });
});

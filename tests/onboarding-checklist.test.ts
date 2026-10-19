import { randomBytes } from "node:crypto";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { getOnboardingChecklist, switchToPayPerOrder } = await import("@/server/onboarding/checklist");
const { parseBusinessProfile, saveBusinessProfile, hideSetupCard, hideSetupCardAs, showSetupCardAgain } = await import("@/server/onboarding/profile");
const { createMerchantAccount } = await import("@/server/onboarding/service");
const { saveMidtransAccount } = await import("@/server/payments/gateway");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("'Siap terima pesanan' against PostgreSQL (#159)", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let membershipId: string;
  let otherId: string;
  const savedKey = process.env.PAYMENT_SECRETS_KEY;

  const timings = (id: string) =>
    db
      .selectFrom("store_channels as sc")
      .innerJoin("stores as s", "s.id", "sc.store_id")
      .select(["sc.channel", "sc.payment_timing"])
      .where("s.merchant_id", "=", id)
      .orderBy("sc.channel")
      .execute();
  const done = async (id: string) => Object.fromEntries((await getOnboardingChecklist(db, id)).steps.map((s) => [s.key, s.done]));

  beforeAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString("base64");
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const signup = async (email: string, name: string) => {
      const result = await createMerchantAccount(db, { businessName: name, fullName: "Bayu", email, password: "password-bayu-1" });
      if (!result.ok) throw new Error("sign-up failed");
      return result.merchantId;
    };
    merchantId = await signup("bayu@warung.test", "Warung Pak Bayu");
    otherId = await signup("lain@warung.test", "Warung Lain");
    membershipId = (await db.selectFrom("memberships").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow()).id;
  });

  afterAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = savedKey;
    await db?.destroy();
  });

  it("starts with nothing done and checks each step from real data", async () => {
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ doneCount: 0, finished: false, gatewayOn: false, counterChannels: 0 });
    await saveBusinessProfile(db, { merchantId, membershipId }, parseBusinessProfile({ businessType: "warung", storeBand: "1", guestChannels: ["table_qr", "takeaway"], firstStoreName: "Pasar Minggu" }));
    const [store] = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).execute();
    await db.insertInto("dishes").values({ merchant_id: merchantId, name: "Es Teh", kind: "item", base_price: 5000 }).execute();
    await db.insertInto("dining_tables").values({ store_id: store.id, code: "1", qr_token: "qr-onboarding-1" }).execute();
    await db.insertInto("merchant_brand").values({ merchant_id: merchantId, logo_url: "https://example.test/logo.png", logo_key: "brand/logo.png" }).execute();
    expect(await done(merchantId)).toEqual({ account: true, menu: true, payment: false, brand: true, tables: true, try: false });
    // Another merchant's data does not count.
    expect(await done(otherId)).toEqual({ account: false, menu: false, payment: false, brand: false, tables: false, try: false });
  });

  it("refuses the switch to pay per order without a gateway", async () => {
    await expect(switchToPayPerOrder(db, { merchantId, membershipId })).rejects.toThrow(/belum tersambung/);
    expect((await timings(merchantId)).map((c) => c.payment_timing)).toEqual(["pay_at_counter", "pay_at_counter"]);
  });

  it("does not count a sandbox account as connected, and refuses the switch on it (#332)", async () => {
    await saveMidtransAccount(db, { merchantId, membershipId, permissions: new Set(["payment.config", "integration.manage"]) }, {
      enabled: true,
      environment: "sandbox",
      clientKey: "SB-Mid-client-TESTONLY12345678",
      serverKey: "SB-Mid-server-TESTONLYabcdWXYZ",
      merchantCode: "",
    });
    // A sandbox gateway takes no money: guests sent to it would think they paid.
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ gatewaySandbox: true, counterChannels: 0 });
    expect((await done(merchantId)).payment).toBe(false);
    await expect(switchToPayPerOrder(db, { merchantId, membershipId })).rejects.toThrow(/uji coba/);
    expect((await timings(merchantId)).map((c) => c.payment_timing)).toEqual(["pay_at_counter", "pay_at_counter"]);
  });

  it("with a production gateway on, switches every counter channel once and leaves the other merchant alone", async () => {
    // Fake production-shaped keys; the test never calls Midtrans.
    await saveMidtransAccount(db, { merchantId, membershipId, permissions: new Set(["payment.config", "integration.manage"]) }, {
      enabled: true,
      environment: "production",
      clientKey: "Mid-client-TESTONLY12345678",
      serverKey: "Mid-server-TESTONLYabcdWXYZ",
      merchantCode: "",
    });
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ gatewayOn: true, gatewaySandbox: false, counterChannels: 2 });
    expect((await done(merchantId)).payment).toBe(true);

    expect(await switchToPayPerOrder(db, { merchantId, membershipId })).toBe(2);
    expect((await timings(merchantId)).map((c) => c.payment_timing)).toEqual(["pay_per_order", "pay_per_order"]);
    expect(await switchToPayPerOrder(db, { merchantId, membershipId })).toBe(0);
    expect((await getOnboardingChecklist(db, merchantId)).counterChannels).toBe(0);
    expect((await timings(otherId)).map((c) => c.payment_timing)).toEqual(["pay_at_counter", "pay_at_counter"]);
    // Only the switch's own records: "Ceritakan usaha" logs its channel change under the same table (#206 follow-up).
    const audits = await db.selectFrom("settings_audit_log").select("new_value").where("merchant_id", "=", merchantId).where("table_name", "=", "store_channels").execute();
    expect(audits.filter((a) => (a.new_value as { paymentTiming?: string } | null)?.paymentTiming === "pay_per_order")).toHaveLength(2);
  });

  it("rolls the switch back when a store would have no method the gateway can take", async () => {
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter" }).where("store_id", "in", (eb) => eb.selectFrom("stores").select("id").where("merchant_id", "=", merchantId)).execute();
    await db.updateTable("merchant_payment_methods").set({ is_enabled: false }).where("merchant_id", "=", merchantId).where("payment_method_code", "=", "qris").execute();
    await expect(switchToPayPerOrder(db, { merchantId, membershipId })).rejects.toThrow(/metode/);
    expect((await timings(merchantId)).map((c) => c.payment_timing)).toEqual(["pay_at_counter", "pay_at_counter"]);
    await db.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("merchant_id", "=", merchantId).where("payment_method_code", "=", "qris").execute();
  });

  it("is finished once hidden, even before the answers are saved", async () => {
    expect((await done(otherId)).account).toBe(false);
    await hideSetupCard(db, otherId);
    expect(await getOnboardingChecklist(db, otherId)).toMatchObject({ hidden: true, finished: true });
    await hideSetupCard(db, merchantId);
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ hidden: true, finished: true });
  });

  it("lets only a business-wide account hide the card, and shows it again (#332)", async () => {
    const [store] = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).execute();
    const user = await db.insertInto("users").values({ email: "manajer@warung.test", full_name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: merchantId, name: "Manajer toko uji" }).returning("id").executeTakeFirstOrThrow();
    const manager = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: merchantId, membership_id: manager.id, store_id: store.id }).execute();
    const limited = { merchantId, membershipId: manager.id };
    const owner = { merchantId, membershipId };

    // Shown again by the owner, the card is back; a store manager cannot hide it for the whole business.
    expect(await showSetupCardAgain(db, owner)).toBe(true);
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ hidden: false });
    expect(await hideSetupCardAs(db, limited)).toBe(false);
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ hidden: false });
    expect(await hideSetupCardAs(db, owner)).toBe(true);
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ hidden: true });
    // Nor can the store manager undo the owner's choice.
    expect(await showSetupCardAgain(db, limited)).toBe(false);
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ hidden: true });
    expect(await showSetupCardAgain(db, owner)).toBe(true);
    expect(await getOnboardingChecklist(db, merchantId)).toMatchObject({ hidden: false });
    // Who hid the card for the business, and who brought it back, is in the settings log (#336); refusals write nothing.
    const log = await db
      .selectFrom("settings_audit_log")
      .select(["changed_by", "new_value"])
      .where("merchant_id", "=", merchantId)
      .where("table_name", "=", "merchant_settings")
      .select("old_value")
      .where(sql<boolean>`new_value ? 'setupCardHiddenAt'`)
      .orderBy("id")
      .execute();
    // The key that really moves, merchant_settings.extra.setupCardHiddenAt: a timestamp, or null while shown (review of #338).
    const at = (value: unknown) => (value as { setupCardHiddenAt: string | null }).setupCardHiddenAt;
    expect(log.map((row) => [at(row.old_value) === null ? null : "time", at(row.new_value) === null ? null : "time"])).toEqual([["time", null], [null, "time"], ["time", null]]);
    expect(Number.isNaN(Date.parse(at(log[1].new_value)!))).toBe(false);
  });
});

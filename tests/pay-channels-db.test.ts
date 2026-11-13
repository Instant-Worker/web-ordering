import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { PayChannel, PayChannelSetting } from "@/lib/payments/pay-channels";

vi.mock("server-only", () => ({}));
// No gateway is wired in this test: QRIS is not available, so only Bayar di kasir can be switched on.
vi.mock("@/server/payments/providers", () => ({ SERVANA_PAY: "servana_pay", isGatewayOn: async () => null, gatewayCanTake: () => false }));

const { loadMethodOffers, paymentChannelOf } = await import("@/server/order/menu");
const { OF_GUEST, payChannelOfMethod } = await import("@/lib/payments/pay-channels");
const { copyStorePayChannels, listGuestPayChannels, listStorePayChannels, saveStorePayChannels } = await import("@/server/payments/pay-channels");

/** PAY-10a (#1274). Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const ORDER: PayChannel[] = ["qris", "pay_at_counter", "virtual_account", "ewallet", "card"];
const only = (on: PayChannel[], order = ORDER): PayChannelSetting[] => order.map((channel) => ({ channel, enabled: on.includes(channel) }));

describe.skipIf(!testDatabaseUrl)("store pay channels (PAY-10a)", () => {
  let db: Kysely<DB>;
  let otherStore = "";
  const actor = { merchantId: MERCHANT, membershipId: null, permissions: ["payment.config"] } as never;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const store = await db.selectFrom("stores").selectAll().where("id", "=", STORE).executeTakeFirstOrThrow();
    const { id, ...rest } = store;
    void id;
    otherStore = (await db.insertInto("stores").values({ ...rest, code: "ZZ2", name: "Toko dua" }).returning("id").executeTakeFirstOrThrow()).id;
  });
  afterAll(async () => db.destroy());

  it("offers Bayar di kasir by default and saves the order the guest sees", async () => {
    expect(await listGuestPayChannels(db, MERCHANT, STORE)).toEqual(["pay_at_counter"]);
    await saveStorePayChannels(db, actor, STORE, only(["pay_at_counter"], ["card", "pay_at_counter", "qris", "ewallet", "virtual_account"]));
    expect((await listStorePayChannels(db, MERCHANT, STORE)).map((c) => c.channel)[1]).toBe("pay_at_counter");
    expect(await listGuestPayChannels(db, MERCHANT, STORE)).toEqual(["pay_at_counter"]);
  });

  it("maps every method the guest page can show to the same pay channel as its guest channel", () => {
    for (const [code, channel] of Object.entries(paymentChannelOf)) expect(payChannelOfMethod(code)).toBe(OF_GUEST[channel]);
  });

  it("reads back the saved order through the guest list (sort_order round trip)", async () => {
    await saveStorePayChannels(db, actor, STORE, only(["pay_at_counter"], ["ewallet", "card", "pay_at_counter", "qris", "virtual_account"]));
    const rows = await db.selectFrom("store_pay_channels").select(["channel", "sort_order"]).where("store_id", "=", STORE).orderBy("sort_order").execute();
    expect(rows.map((r) => r.channel)).toEqual(["ewallet", "card", "pay_at_counter", "qris", "virtual_account"]);
    expect((await listStorePayChannels(db, MERCHANT, STORE)).map((c) => c.channel)).toEqual(["ewallet", "card", "pay_at_counter", "qris", "virtual_account"]);
    expect(await listGuestPayChannels(db, MERCHANT, STORE)).toEqual(["pay_at_counter"]);
  });

  it("hides a channel that is off from guests and orders the rest as Studio saved (R-PCG-05)", async () => {
    const codes = async () => (await loadMethodOffers(db, MERCHANT, STORE, "takeaway")).map((o) => o.code);
    await db.deleteFrom("store_pay_channels").where("store_id", "=", STORE).execute();
    const before = await codes();
    expect(before).toContain("qris");
    const rows = [["pay_at_counter", false], ["qris", false], ["virtual_account", true], ["ewallet", true], ["card", false]] as const;
    await db.insertInto("store_pay_channels").values(rows.map(([channel, is_enabled], sort_order) => ({ store_id: STORE, channel, is_enabled, sort_order }))).execute();
    const after = await codes();
    expect(after).not.toContain("qris");
    expect(after.length).toBeLessThan(before.length);
    await db.deleteFrom("store_pay_channels").where("store_id", "=", STORE).execute();
  });

  it("refuses to switch off Bayar di kasir and a channel that is not available, and keeps the old list", async () => {
    await expect(saveStorePayChannels(db, actor, STORE, only([]))).rejects.toThrow("Bayar di kasir harus selalu aktif sebagai cadangan.");
    await expect(saveStorePayChannels(db, actor, STORE, only(["qris", "pay_at_counter"]))).rejects.toThrow("QRIS belum tersedia.");
    expect((await listStorePayChannels(db, MERCHANT, STORE)).find((c) => c.enabled)?.channel).toBe("pay_at_counter");
  });

  it("writes who changed it, with the old and the new list", async () => {
    const audit = await db.selectFrom("settings_audit_log").selectAll().where("table_name", "=", "store_pay_channels").where("record_id", "=", STORE).execute();
    expect(audit.length).toBeGreaterThan(0);
    expect(audit[0].old_value).toBeTruthy();
    expect(audit[0].new_value).toBeTruthy();
  });

  it("copies a list to another store of the merchant and refuses a store of someone else", async () => {
    await copyStorePayChannels(db, actor, STORE, [otherStore]);
    expect(await listStorePayChannels(db, MERCHANT, otherStore)).toEqual(await listStorePayChannels(db, MERCHANT, STORE));
    await expect(copyStorePayChannels(db, actor, STORE, ["4e0d0000-0000-4000-8000-0000000009ff"])).rejects.toThrow();
    await expect(copyStorePayChannels(db, actor, STORE, [])).rejects.toThrow("Pilih toko tujuan.");
  });
});

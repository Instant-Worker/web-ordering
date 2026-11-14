import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));
const gateway = vi.hoisted(() => ({ provider: "servana_pay" as string | null }));
vi.mock("@/server/payments/providers", () => ({
  SERVANA_PAY: "servana_pay",
  isGatewayOn: async () => (gateway.provider ? { integrationId: "i", providerCode: gateway.provider, name: "G" } : null),
  gatewayCanTake: () => true,
}));
const pay = vi.hoisted(() => ({ online: new Set<string>(), fail: false }));
vi.mock("@/server/payments/pay/offers", async (original) => ({
  ...(await original<typeof import("@/server/payments/pay/offers")>()),
  payOnlineMethodsFor: async () => (pay.fail ? new Set<string>() : pay.online),
}));

const { loadMethodOffers } = await import("@/server/order/menu");

/** Guest offers follow Servana Pay's per-store switches (PAY-07). DB part runs with a disposable database: TEST_DATABASE_URL=postgres://... npm test */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";

describe.skipIf(!testDatabaseUrl)("guest payment offers on Servana Pay", () => {
  let db: Kysely<DB>;
  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
  });
  afterAll(async () => db.destroy());
  beforeEach(() => {
    gateway.provider = "servana_pay";
    pay.online = new Set(["qris"]);
    pay.fail = false;
  });
  const codes = async () => (await loadMethodOffers(db, MERCHANT, STORE, "takeaway")).map((o) => o.code);

  it("offers only the online methods Pay has on for the store", async () => {
    expect(await codes()).toEqual(["qris"]);
    pay.online = new Set(["qris", "va_bca"]);
    expect(await codes()).toEqual(expect.arrayContaining(["qris", "va_bca"]));
    expect(await codes()).not.toContain("gopay");
  });

  it("offers no online method when Pay says none, or cannot be read", async () => {
    pay.online = new Set();
    expect(await codes()).toEqual([]);
    pay.online = new Set(["qris"]);
    pay.fail = true;
    expect(await codes()).toEqual([]);
  });

  it("does not offer a card even when the merchant has it on and Pay has it switched on (owner, 14 Nov 2026)", async () => {
    await db
      .insertInto("merchant_payment_methods")
      .values({ merchant_id: MERCHANT, payment_method_code: "card", is_enabled: true, integration_id: null })
      .onConflict((oc) => oc.columns(["merchant_id", "payment_method_code"]).doUpdateSet({ is_enabled: true }))
      .execute();
    pay.online = new Set(["qris", "card"]);
    const offered = await codes();
    expect(offered).toContain("qris");
    expect(offered).not.toContain("card");
  });

  it("leaves a merchant on another gateway, or on none, as it was", async () => {
    pay.online = new Set();
    gateway.provider = "midtrans";
    expect(await codes()).toEqual(expect.arrayContaining(["qris", "gopay", "va_bca"]));
    gateway.provider = null;
    expect(await codes()).toEqual(expect.arrayContaining(["qris", "gopay", "va_bca"]));
  });
});

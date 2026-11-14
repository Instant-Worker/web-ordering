import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { GatewayCredentials, PaymentGateway } from "@/server/payments/gateway";
import type { GuestCard, PaymentProvider, PaymentRequest } from "@/lib/integrations/payment-provider";
import type { MidtransHttpRequest, MidtransHttpResponse } from "@/server/payments/midtrans/transport";

vi.mock("server-only", () => ({}));
vi.mock("@/server/counter/printing", async (importOriginal) => importOriginal());

const { parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { saveMidtransAccount } = await import("@/server/payments/gateway");
const { MidtransPaymentProvider } = await import("@/server/payments/midtrans/adapter");
const { CARD_WAITING, payWithCard } = await import("@/server/payments/online");
const { PaymentProviderError } = await import("@/lib/integrations/payment-provider");

/*
 * A card payment against PostgreSQL (PAY-14): the order waits for a card, the card goes to the gateway once, a refused card
 * leaves a new payment waiting, and the card number and CVV are in no table. The order is placed through the Midtrans fake the
 * other payment suites use and then turned into a waiting card payment; the gateway that takes the card is a fake provider.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const OWNER = { merchantId: MERCHANT, membershipId: null, permissions: new Set(["payment.config", "integration.manage"]) };
const PAN = "4000000000001091";
const CVV = "737";
const CARD: GuestCard = { number: PAN, expiry: "1228", cvv: CVV, holderName: "Sari Test", email: "sari@example.test", phone: "081234567890", address: "Jl. Uji 1", city: "Jakarta", state: "DKI Jakarta", postalCode: "12345", country: "ID" };

describe.skipIf(!testDatabaseUrl)("card payment, against PostgreSQL", () => {
  let db: Kysely<DB>;
  let kopi = "";
  const midtrans = async (request: MidtransHttpRequest): Promise<MidtransHttpResponse> => {
    const id = (JSON.parse(request.body!) as { transaction_details: { order_id: string } }).transaction_details.order_id;
    return { status: 201, body: { token: `tok-${id}`, redirect_url: `https://app.sandbox.midtrans.com/snap/v4/redirection/tok-${id}` } };
  };

  /** A gateway whose provider takes the card the way a test says. */
  function gateway(answer: (request: PaymentRequest) => Promise<{ token: string; redirectUrl: string }>) {
    const requests: PaymentRequest[] = [];
    const provider = { provider: "servana_pay", createCheckout: async (request: PaymentRequest) => (requests.push(request), { providerPaymentId: request.providerPaymentId, ...(await answer(request)) }) } as unknown as PaymentProvider;
    return { requests, gateway: { integrationId: "int", provider, canTake: () => true } as PaymentGateway };
  }

  /** An order waiting for a card: placed online, then its payment turned into the "waiting for the card" kind. */
  async function waitingOrder() {
    const items = [{ dishId: kopi, qty: 1, note: null, options: [] as never[] }];
    const quote = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items }, NOON);
    const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items, customerName: "Sari", expectedGrandTotal: quote.grandTotal, paymentChannel: "QRIS" });
    const { order } = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON, { providerFactory: (c: GatewayCredentials) => new MidtransPaymentProvider(c as { environment: "sandbox" | "production"; serverKey: string }, midtrans) });
    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "card" }).onConflict((oc) => oc.doNothing()).execute();
    const method = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "card").executeTakeFirstOrThrow();
    await db.updateTable("payments").set({ provider_token: CARD_WAITING, checkout_url: null, merchant_payment_method_id: method.id }).where("order_id", "=", order.id).execute();
    return order.id;
  }
  const paymentsOf = (orderId: string) => db.selectFrom("payments").selectAll().where("order_id", "=", orderId).orderBy("created_at").execute();
  const now = () => NOON;

  beforeAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString("base64");
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu Gula Aren", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: kopi, sort_order: 0 }).execute();
    await db.insertInto("store_hours").values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" }))).execute();
    await saveMidtransAccount(db, OWNER, { enabled: true, environment: "sandbox", clientKey: "SB-Mid-client-TESTONLY12345678", serverKey: "SB-Mid-server-TESTONLYabcdWXYZ", merchantCode: "" });
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("sends the card to the gateway once and keeps the 3-D Secure page as the payment's link", async () => {
    const orderId = await waitingOrder();
    const { gateway: g, requests } = gateway(async () => ({ token: "https://3ds.example/p/1", redirectUrl: "https://3ds.example/p/1" }));
    const session = await payWithCard(db, g, { merchantId: MERCHANT, orderId, card: CARD, customerName: "Sari Test" }, now());
    expect(session).toMatchObject({ status: "pending", redirectUrl: "https://3ds.example/p/1" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ methods: ["card"], card: { number: PAN, cvv: CVV } });
    const [payment] = await paymentsOf(orderId);
    expect(payment).toMatchObject({ status: "pending", provider_token: "https://3ds.example/p/1" });
  });

  it("charges the card once when two taps arrive together", async () => {
    const orderId = await waitingOrder();
    const { gateway: g, requests } = gateway(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { token: "card_processing", redirectUrl: "" };
    });
    const results = await Promise.allSettled([1, 2].map(() => payWithCard(db, g, { merchantId: MERCHANT, orderId, card: CARD, customerName: null }, now())).flat());
    expect(requests).toHaveLength(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "not_waiting_for_card" } });
  });

  it("closes a refused card's payment and leaves a new one waiting, so another card can be tried", async () => {
    const orderId = await waitingOrder();
    const { gateway: g } = gateway(async () => {
      throw new PaymentProviderError("Servana Pay payment answered 502", false);
    });
    await expect(payWithCard(db, g, { merchantId: MERCHANT, orderId, card: CARD, customerName: null }, now())).rejects.toMatchObject({ code: "card_refused" });
    const rows = await paymentsOf(orderId);
    expect(rows.map((r) => [r.status, r.provider_token])).toEqual([["failed", "card_sending"], ["pending", CARD_WAITING]]);
    expect(rows[1].provider_ref).toBe(rows[1].id);
  });

  it("keeps the same payment when the gateway did not answer, so a retry cannot charge the card twice", async () => {
    const orderId = await waitingOrder();
    const down = gateway(async () => {
      throw new PaymentProviderError("down", true);
    });
    await expect(payWithCard(db, down.gateway, { merchantId: MERCHANT, orderId, card: CARD, customerName: null }, now())).rejects.toMatchObject({ code: "payment_unavailable" });
    const rows = await paymentsOf(orderId);
    expect(rows.map((r) => [r.status, r.provider_token])).toEqual([["pending", CARD_WAITING]]);
  });

  it("refuses an order that is not waiting for a card", async () => {
    const orderId = await waitingOrder();
    await db.updateTable("payments").set({ provider_token: "tok-qris" }).where("order_id", "=", orderId).execute();
    await expect(payWithCard(db, gateway(async () => ({ token: "x", redirectUrl: "" })).gateway, { merchantId: MERCHANT, orderId, card: CARD, customerName: null }, now())).rejects.toMatchObject({ code: "not_waiting_for_card" });
  });

  it("keeps the card number and CVV out of every table", async () => {
    const tables = (await sql<{ table_name: string }>`select table_name from information_schema.tables where table_schema = 'public'`.execute(db)).rows;
    let all = "";
    for (const { table_name } of tables) all += JSON.stringify((await sql`select * from ${sql.table(table_name)}`.execute(db)).rows);
    expect(all).not.toContain(PAN);
    expect(all).not.toContain(`"${CVV}"`);
  });
});

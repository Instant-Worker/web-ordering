import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { hashPassword } from "@/server/auth/password";
import { registerCounterDevice } from "./counter-device";
import { handleCounterRequest } from "@/server/counter/http";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { PayPaymentProvider, type PayHttpRequest, type PayHttpResponse } from "@/server/payments/pay/client";
import { handlePayEvent, verifyPaySignature } from "@/server/payments/pay/webhook";
import type { GatewayCredentials } from "@/server/payments/gateway";

/*
 * Counter QRIS for a merchant on Servana Pay (PAY-09), against PostgreSQL and a fake Pay API: the QR
 * comes from Pay, the payment turns paid only from Pay's own status (a signed event only prompts that
 * check), and a cashier cannot claim QRIS by hand. Nothing reaches Pay or uses a real key.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const PASSWORD = "kasir-nostro-2026";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

/** Answers like Servana Pay: token, create payment, list by reference, cancel. */
class FakePay {
  readonly created: Loose[] = [];
  readonly payments = new Map<string, Loose>();

  transport = async (request: PayHttpRequest): Promise<PayHttpResponse> => {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/auth/token")) return { status: 200, body: { access_token: "jwt", expires_in: 600 } };
    if (request.method === "POST" && url.pathname.endsWith("/payments")) {
      const body = JSON.parse(request.body!) as Loose;
      this.created.push(body);
      const existing = this.payments.get(body.reference);
      if (existing) return { status: 200, body: { payment_id: existing.payment_id, instruction: existing.instruction } };
      const payment = { payment_id: `pay-${body.reference}`, reference: body.reference, amount: body.amount, method: body.method, status: "pending", instruction: { kind: "qr_string", value: `PAYQR-${body.reference}` } };
      this.payments.set(body.reference, payment);
      return { status: 201, body: payment };
    }
    if (request.method === "GET" && url.pathname.endsWith("/payments")) {
      const found = this.payments.get(url.searchParams.get("reference") ?? "");
      return { status: 200, body: { data: found ? [found] : [] } };
    }
    if (url.pathname.endsWith("/cancel")) {
      const found = [...this.payments.values()].find((p) => url.pathname.includes(p.payment_id));
      if (found?.status === "pending") found.status = "cancelled";
      return { status: found ? 200 : 404, body: found ?? null };
    }
    return { status: 404, body: null };
  };

  pay(reference: string, extra: Loose = {}) {
    Object.assign(this.payments.get(reference)!, { status: "paid", ...extra });
  }
}

describe.skipIf(!testDatabaseUrl)("Counter QRIS through Servana Pay against PostgreSQL", () => {
  let db: Kysely<DB>;
  const pay = new FakePay();
  let deviceToken = "";
  let session = "";
  let dish = "";
  const deps = () => ({ providerFactory: (credentials: GatewayCredentials) => {
      // The integration must route to Pay, not only be answered by the fake.
      expect(credentials.provider).toBe("servana_pay");
      return new PayPaymentProvider({ baseUrl: "https://pay.test/v1", clientId: "c", clientSecret: "s" }, (credentials as { merchantId: string }).merchantId, pay.transport);
    },
  });

  const call = async (method: string, route: string, opts: { body?: unknown; now?: Date } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: opts.now ?? NOON, orderBaseUrl: null, paymentDeps: deps() });
    return { status: response.status, body: (await response.json()) as { data?: Loose; error?: { code: string; details: Loose } } };
  };
  const data = async (reply: Promise<Awaited<ReturnType<typeof call>>>) => {
    const r = await reply;
    if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body.error)}`);
    return r.body.data;
  };
  const newOrder = async () => (await data(call("POST", "orders", { body: { id: randomUUID(), channel: "takeaway", items: [{ id: randomUUID(), dishId: dish, qty: 1 }], printKitchen: false } }))).order.id as string;

  beforeAll(async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString("base64");
    process.env.PAY_API_URL = "https://pay.test/v1";
    process.env.PAY_CLIENT_ID = "c";
    process.env.PAY_CLIENT_SECRET = "s";
    process.env.PAY_WEBHOOK_SECRET = "whsec_test_only";
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    dish = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Nasi Goreng Kampung", base_price: 50_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Makanan" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dish }).execute();
    const integration = await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "servana_pay", status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db
      .insertInto("merchant_payment_methods")
      .values([{ merchant_id: MERCHANT, payment_method_code: "qris", integration_id: integration.id }])
      .onConflict((oc) => oc.columns(["merchant_id", "payment_method_code"]).doUpdateSet({ is_enabled: true, integration_id: integration.id }))
      .execute();
    const user = await db.insertInto("users").values({ email: "budi@nostro.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).execute();
    deviceToken = (await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "POS-01" }, NOON)).deviceToken;
    session = (await data(call("POST", "auth/login", { body: { email: "budi@nostro.test", password: PASSWORD } }))).sessionToken;
    await data(call("POST", "shifts", { body: { id: randomUUID(), openingCash: 100_000 } }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("offers QRIS and shows the QR Pay made for the exact amount, once per payment id", async () => {
    expect((await data(call("GET", "sync/pull"))).counterQris.available).toBe(true);
    const orderId = await newOrder();
    const id = randomUUID();
    const first = await data(call("POST", "payments/qris", { body: { id, orderId, amount: 50_000 } }));
    const again = await data(call("POST", "payments/qris", { body: { id, orderId, amount: 50_000 } }));
    expect(first.payment).toMatchObject({ id, status: "pending", amount: 50_000, qrString: `PAYQR-${id}` });
    expect(again.payment.qrString).toBe(first.payment.qrString);
    const charged = pay.created.filter((c) => c.reference === id);
    expect(charged).toHaveLength(1);
    expect(charged[0]).toMatchObject({ amount: 50_000, method: "qris" });
  });

  it("is paid only from Pay's own status; a signed event prompts that check and a wrong amount is not paid", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    await data(call("POST", "payments/qris", { body: { id, orderId, amount: 50_000 } }));
    const claimed = await call("POST", "payments", { body: { id: randomUUID(), orderId, method: "qris", amount: 50_000 } });
    expect(claimed.status).toBe(422);

    const event = { type: "payment.paid", merchant_id: MERCHANT, data: { reference: id } };
    pay.pay(id, { amount: 45_000 });
    expect((await handlePayEvent(db, event, deps())).outcome).not.toBe("paid");
    expect((await data(call("GET", `payments/${id}`))).payment.status).toBe("pending");

    pay.pay(id, { amount: 50_000 });
    const body = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const header = `t=${t},v1=${createHmac("sha256", "whsec_test_only").update(`${t}.${body}`).digest("hex")}`;
    expect(verifyPaySignature(header, body, "whsec_test_only")).toBe(true);
    expect((await handlePayEvent(db, event, deps())).status).toBe(200);
    const paid = await data(call("GET", `payments/${id}`));
    expect(paid.payment).toMatchObject({ status: "paid", qrString: null });
    expect(paid.order).toMatchObject({ paymentStatus: "paid", outstanding: 0 });
    const row = await db.selectFrom("payments").select(["provider_transaction_id"]).where("id", "=", id).executeTakeFirstOrThrow();
    expect(row.provider_transaction_id).toBe(`pay-${id}`);
    // The same event again changes nothing.
    expect((await handlePayEvent(db, event, deps())).status).toBe(200);
  });

  it("cancels an unpaid QR at Pay", async () => {
    const orderId = await newOrder();
    const id = randomUUID();
    await data(call("POST", "payments/qris", { body: { id, orderId, amount: 50_000 } }));
    const cancelled = await data(call("POST", `payments/${id}/cancel`));
    expect(cancelled.payment.status).toBe("cancelled");
    expect(pay.payments.get(id)!.status).toBe("cancelled");
  });
});

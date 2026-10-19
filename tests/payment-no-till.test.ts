import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { loadOrderPage } = await import("@/server/order/menu");
const { onlinePaymentFallback } = await import("@/server/payments/fallback");
const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { hashPassword } = await import("@/server/auth/password");
const { orderingBlock } = await import("@/lib/ordering/availability");
const { getOrderingCopy } = await import("@/lib/ordering/copy");

/*
 * Review 5566073407 of #201: a merchant whose channels were already "bayar tiap pesan" before the counter
 * fallback, with no gateway and no Tunai, as db/seeds/dev_nostro.sql leaves it. The fallback would place
 * the order "Bayar di kasir" and send it to the kitchen, and then Counter could not take the money
 * (422 "Metode bayar ini belum aktif untuk merchant."). The rule (coordinator and PM, 19 Okt 2026): the
 * fallback applies only while the till can take money; otherwise the guest is refused, the menu stays
 * an e-menu, and nothing is switched on for the merchant. Once Tunai is on, the order goes through and
 * is paid in cash. Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const PASSWORD = "kasir-nostro-2026";
const REFUSAL = "Toko ini belum menerima pesanan online. Silakan pesan langsung di kasir.";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

describe.skipIf(!testDatabaseUrl)("pay-first channel with no gateway and no Tunai (review 5566073407 of #201)", () => {
  let db: Kysely<DB>;
  let dishId = "";
  let deviceToken = "";
  let session = "";

  const order = () =>
    parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: [{ dishId, qty: 2, note: null, options: [] }], customerName: "Rina", expectedGrandTotal: 40_000 });
  const call = async (method: string, route: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const request = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, request, route.split("?")[0].split("/"), { now: NOON, orderBaseUrl: null });
    const json = (await response.json()) as { data?: Loose; error?: Loose };
    if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${JSON.stringify(json.error)}`);
    return json.data;
  };
  const cashRow = () =>
    db.selectFrom("merchant_payment_methods").select("is_enabled").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirst();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    // The merchant as it was before the fallback: both channels pay first, QRIS/GoPay/VA, no gateway, no Tunai.
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    dishId = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Susu", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dishId, sort_order: 0 }).execute();

    const user = await db.insertInto("users").values({ email: "budi@nostro.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).execute();
    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, NOON);
    deviceToken = (await call("POST", "devices/pair", { pairingCode: registered.pairingCode })).deviceToken;
    session = (await call("POST", "auth/login", { email: "budi@nostro.test", password: PASSWORD })).sessionToken;
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("refuses the guest order instead of placing one the till cannot settle, and switches nothing on", async () => {
    expect(await cashRow()).toBeUndefined();
    const refused = placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON);
    await expect(refused).rejects.toMatchObject({ code: "no_payment", message: REFUSAL });
    await expect(quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, { channel: "takeaway", items: order().items }, NOON)).rejects.toMatchObject({ code: "no_payment" });
    expect(await db.selectFrom("orders").select("id").where("store_id", "=", STORE).execute()).toEqual([]);
    expect(await cashRow()).toBeUndefined();
  });

  it("opens the menu as an e-menu, with ordering off and the reason said", async () => {
    const page = await loadOrderPage(db, "nostro-cafe", TAKEAWAY);
    expect(page?.ordering).toMatchObject({ mode: "order", open: false, reason: "no_payment" });
    expect(orderingBlock(page!.ordering)).toBe("no_payment");
    expect(page?.menu.menuItems.map((item) => item.name)).toContain("Kopi Susu");
    const notice = getOrderingCopy("id").storeNotice.no_payment;
    expect(`${notice.title}. ${notice.body}`).toBe(REFUSAL);
    expect(getOrderingCopy("id").orderError.no_payment).toBe(REFUSAL);
  });

  it("tells Studio that QR orders cannot come in, for every channel", async () => {
    expect(await onlinePaymentFallback(db, MERCHANT)).toEqual({
      state: "blocked",
      reason: "none",
      all: true,
      channels: [
        { storeName: "Nostro Cafe Tebet", channel: "dine_in" },
        { storeName: "Nostro Cafe Tebet", channel: "takeaway" },
      ],
    });
  });

  it("once Tunai is on, places the order at the counter and Counter takes the cash", async () => {
    await db.insertInto("merchant_payment_methods").values({ merchant_id: MERCHANT, payment_method_code: "cash_at_counter", is_enabled: true }).execute();
    expect((await onlinePaymentFallback(db, MERCHANT))?.state).toBe("counter");
    expect((await loadOrderPage(db, "nostro-cafe", TAKEAWAY))?.ordering.reason).not.toBe("no_payment");
    const placed = await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON);
    const row = await db.selectFrom("orders").select(["status", "payment_status"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "placed", payment_status: "pay_at_counter" });
    await call("POST", "payments", { id: randomUUID(), orderId: placed.order.id, method: "cash_at_counter", amount: 40_000, tendered: 50_000 });
    const payment = await db.selectFrom("payments").select("status").where("order_id", "=", placed.order.id).executeTakeFirstOrThrow();
    expect(payment.status).toBe("paid");
  });

  it("a store with its own method list needs Tunai on that list too", async () => {
    const cash = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "cash_at_counter").executeTakeFirstOrThrow();
    const qris = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow();
    // The store keeps its own list with only QRIS on it: Counter would refuse Tunai there (counter/payments.ts).
    await db.insertInto("store_payment_methods").values({ store_id: STORE, merchant_payment_method_id: qris.id, is_enabled: true, sort_order: 0 }).execute();
    await expect(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON)).rejects.toMatchObject({ code: "no_payment" });
    await db.insertInto("store_payment_methods").values({ store_id: STORE, merchant_payment_method_id: cash.id, is_enabled: true, sort_order: 1 }).execute();
    await expect(placeGuestOrder(db, "nostro-cafe", TAKEAWAY, order(), NOON)).resolves.toBeDefined();
  });
});

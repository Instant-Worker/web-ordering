import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { ALWAYS_ON_SALE } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const warned = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/server/telemetry/posthog", async (original) => ({
  ...(await original<typeof import("@/server/telemetry/posthog")>()),
  captureServerMessage: (...args: unknown[]) => void warned.push(args),
}));

const { parseGuestOrderInput, placeGuestOrder } = await import("@/server/order/place");
const { createTestPass } = await import("@/server/order/test-orders");
const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { hashPassword } = await import("@/server/auth/password");
const { buildOrderSnapshot, relayOrderEvents } = await import("@/server/crm-bridge");
const { applyOrderSnapshot } = await import("@/server/crm/orders");
const { crmDb } = await import("@/server/crm/db");
const { getCounterReceipt } = await import("@/server/receipts/read");

/*
 * WhatsApp receipts (#402): the cashier's "Kirim struk ke WA" on the Lunas screen, the token page it
 * links to, and the web or QR order's receipt once it is paid (decision B of #595). The
 * development fake sender stands in for OpenWA; nothing is sent, only queued.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-10-21T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const PASSWORD = "kasir-uji-2026";
const BASE = "https://order.example.com";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

describe.skipIf(!testDatabaseUrl)("WhatsApp receipts from Counter and from web orders (#402)", () => {
  let db: Kysely<DB>;
  let kopi = "";
  let deviceToken = "";
  let session = "";

  const request = async (method: string, route: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const req = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, req, route.split("?")[0].split("/"), { now: NOON, orderBaseUrl: null });
    return { status: response.status, json: (await response.json()) as { data?: Loose; error?: Loose } };
  };
  const call = async (method: string, route: string, body?: unknown) => {
    const { status, json } = await request(method, route, body);
    if (status !== 200) throw new Error(`HTTP ${status}: ${JSON.stringify(json.error)}`);
    return json.data;
  };
  const counterOrder = async () => {
    const id = randomUUID();
    await call("POST", "orders", { id, channel: "takeaway", printKitchen: false, items: [{ id: randomUUID(), dishId: kopi, qty: 2 }] });
    await call("POST", "payments", { id: randomUUID(), orderId: id, method: "cash_at_counter", amount: 40_000, tendered: 50_000 });
    return id;
  };
  const webOrder = async (phone: string | null, options: { testToken?: string } = {}) => {
    const input = parseGuestOrderInput({
      idempotencyKey: randomUUID(),
      channel: "takeaway",
      items: [{ dishId: kopi, qty: 2, note: null, options: [] }],
      customerName: "Rina",
      ...(phone ? { customerPhone: phone } : {}),
      expectedGrandTotal: 40_000,
    });
    return (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, NOON, options)).order.id;
  };
  /** Paid at the counter: the moment a guest order's receipt is due (decision B, #595). */
  const pay = (orderId: string) => db.updateTable("orders").set({ payment_status: "paid", paid_at: NOON }).where("id", "=", orderId).execute();
  const receipts = (orderId: string) =>
    db.selectFrom("crm_messages").select(["channel", "purpose", "status", "to_address", "body", "dedupe_key"]).where("merchant_id", "=", MERCHANT).where("dedupe_key", "like", `receipt:${orderId}:%`).orderBy("created_at").execute();
  const rows = (orderId: string) => db.selectFrom("order_receipts").selectAll().where("order_id", "=", orderId).orderBy("created_at").execute();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Struk", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Struk", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: kopi, sort_order: 0 }).execute();
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter", is_enabled: true }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();

    const user = await db.insertInto("users").values({ email: "budi@struk.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: user.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).execute();
    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, NOON);
    deviceToken = (await call("POST", "devices/pair", { pairingCode: registered.pairingCode })).deviceToken;
    session = (await call("POST", "auth/login", { email: "budi@struk.test", password: PASSWORD })).sessionToken;
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe("at Counter", () => {
    it("queues one receipt to the typed number, links it to a token page, and attaches the number for points", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await counterOrder();
      const answer = await call("POST", `orders/${id}/receipt`, { phone: "0812 3456 7890" });
      expect(answer).toEqual({ orderId: id, phone: "+6281234567890", receipt: "queued" });
      expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", id).executeTakeFirstOrThrow()).customer_phone).toBe("+6281234567890");
      const [row] = await rows(id);
      expect(row).toMatchObject({ merchant_id: MERCHANT, store_id: STORE, phone: "+6281234567890" });
      expect(row.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(row.requested_by).not.toBeNull();

      await relayOrderEvents(db, NOON);
      const order = await db.selectFrom("orders").select("order_no").where("id", "=", id).executeTakeFirstOrThrow();
      expect(await receipts(id)).toEqual([
        {
          channel: "whatsapp",
          purpose: "transactional",
          status: "queued",
          to_address: "+6281234567890",
          body: `Makasih sudah mampir ke Nostro Cafe Tebet! Struk pesanan ${order.order_no} (Rp40.000) bisa dilihat di ${BASE}/order/nostro-cafe/struk/${row.token} ya.`,
          dedupe_key: `receipt:${id}:+6281234567890`,
        },
      ]);
      // The number collects the order's points like the cart's "No. HP pelanggan (poin)".
      const crmOrder = await db.selectFrom("crm_orders").select("customer_id").where("source_order_id", "=", id).executeTakeFirstOrThrow();
      expect(crmOrder.customer_id).not.toBeNull();
    });

    it("sends nothing more for a second tap with the same number, and one more for a corrected number", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await counterOrder();
      await call("POST", `orders/${id}/receipt`, { phone: "081234567891" });
      await relayOrderEvents(db, NOON);
      expect(await call("POST", `orders/${id}/receipt`, { phone: "+62 812-3456-7891" })).toMatchObject({ receipt: "already_sent" });
      await relayOrderEvents(db, NOON);
      expect(await receipts(id)).toHaveLength(1);

      expect(await call("POST", `orders/${id}/receipt`, { phone: "081234567892" })).toMatchObject({ receipt: "queued", phone: "+6281234567892" });
      await relayOrderEvents(db, NOON);
      expect((await receipts(id)).map((m) => m.to_address)).toEqual(["+6281234567891", "+6281234567892"]);
      expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", id).executeTakeFirstOrThrow()).customer_phone).toBe("+6281234567892");
    });

    it("still saves the number for points when WhatsApp cannot send, and queues no receipt then or later", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      vi.stubEnv("CRM_MESSAGE_SENDER", "off");
      const id = await counterOrder();
      expect(await call("POST", `orders/${id}/receipt`, { phone: "081234567893" })).toEqual({ orderId: id, phone: "+6281234567893", receipt: "unavailable" });
      expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", id).executeTakeFirstOrThrow()).customer_phone).toBe("+6281234567893");
      expect(await rows(id)).toEqual([]);
      vi.unstubAllEnvs();
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await relayOrderEvents(db, NOON);
      expect(await receipts(id)).toEqual([]);
    });

    it("answers queued only when the message is in the queue: not for a guest CRM will not message (review of #592)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const first = await counterOrder();
      expect(await call("POST", `orders/${first}/receipt`, { phone: "081234567870" })).toMatchObject({ receipt: "queued" });
      // Queued means a queued WhatsApp row exists already, before any relay tick.
      expect(await receipts(first)).toEqual([expect.objectContaining({ status: "queued", to_address: "+6281234567870" })]);

      // The order's guest then erased from CRM: CRM skips the order, so a corrected number gets no
      // receipt. The number is kept on the order, the receipt row is undone, and nothing goes later.
      const crm = await db.selectFrom("crm_orders").select("customer_id").where("source_order_id", "=", first).executeTakeFirstOrThrow();
      await db.updateTable("crm_customers").set({ status: "erased" }).where("id", "=", crm.customer_id!).execute();
      expect(await call("POST", `orders/${first}/receipt`, { phone: "081234567871" })).toMatchObject({ receipt: "unavailable" });
      expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", first).executeTakeFirstOrThrow()).customer_phone).toBe("+6281234567871");
      expect((await rows(first)).map((row) => row.phone)).toEqual(["+6281234567870"]);
      await relayOrderEvents(db, NOON);
      expect((await receipts(first)).map((m) => m.to_address)).toEqual(["+6281234567870"]);
      await db.updateTable("crm_customers").set({ status: "active" }).where("id", "=", crm.customer_id!).execute();
    });

    it("answers failed, not unavailable, when CRM cannot make the struk, and keeps the number (review 5599799705)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await counterOrder();
      // CRM breaks while queuing the message.
      await sql`CREATE FUNCTION zz_break() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'crm down'; END $$`.execute(db);
      await sql`CREATE TRIGGER zz_break BEFORE INSERT ON crm_messages FOR EACH ROW EXECUTE FUNCTION zz_break()`.execute(db);
      try {
        expect(await call("POST", `orders/${id}/receipt`, { phone: "081234567873" })).toMatchObject({ receipt: "failed" });
      } finally {
        await sql`DROP TRIGGER zz_break ON crm_messages`.execute(db);
        await sql`DROP FUNCTION zz_break()`.execute(db);
      }
      expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", id).executeTakeFirstOrThrow()).customer_phone).toBe("+6281234567873");
      expect(await rows(id)).toEqual([]);
      // CRM back: a new tap queues it.
      expect(await call("POST", `orders/${id}/receipt`, { phone: "081234567873" })).toMatchObject({ receipt: "queued" });
    });

    it("refuses an unpaid order: a struk is proof of payment (#595, B)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = randomUUID();
      await call("POST", "orders", { id, channel: "takeaway", printKitchen: false, items: [{ id: randomUUID(), dishId: kopi, qty: 1 }] });
      const refused = await request("POST", `orders/${id}/receipt`, { phone: "081234567872" });
      expect(refused.status).toBe(409);
      expect(refused.json.error).toMatchObject({ code: "invalid_state", details: { reason: "not_paid" } });
      expect(await rows(id)).toEqual([]);
    });

    it("needs a public address for the link", async () => {
      vi.stubEnv("ORDER_BASE_URL", "");
      const id = await counterOrder();
      expect(await call("POST", `orders/${id}/receipt`, { phone: "081234567894" })).toMatchObject({ receipt: "unavailable" });
      expect(await rows(id)).toEqual([]);
    });

    it("refuses a test order, a bad number and another store's order", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const pass = await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON);
      const test = await webOrder(null, { testToken: pass.token });
      const refused = await request("POST", `orders/${test}/receipt`, { phone: "081234567895" });
      expect(refused.status).toBe(409);
      expect(refused.json.error).toMatchObject({ code: "invalid_state", details: { reason: "test_order" } });
      expect(await rows(test)).toEqual([]);

      const id = await counterOrder();
      expect((await request("POST", `orders/${id}/receipt`, { phone: "12" })).status).toBe(400);
      expect((await request("POST", `orders/${randomUUID()}/receipt`, { phone: "081234567895" })).status).toBe(404);
    });
  });

  describe("the owner's struk text: no promo, no link (PM ordering on #592, P-3)", () => {
    const KEY = "receipt.order.santai";
    const DEFAULT = (orderNo: string, token: string) =>
      `Makasih sudah mampir ke Nostro Cafe Tebet! Struk pesanan ${orderNo} (Rp40.000) bisa dilihat di ${BASE}/order/nostro-cafe/struk/${token} ya.`;
    const orderNo = async (id: string) => (await db.selectFrom("orders").select("order_no").where("id", "=", id).executeTakeFirstOrThrow()).order_no;
    const setBody = async (body: string) => {
      const { ensureStyleTemplate } = await import("@/server/crm/styles");
      const template = await ensureStyleTemplate(crmDb(db), MERCHANT, KEY);
      await db.updateTable("crm_message_templates").set({ body, body_edited_at: NOON }).where("id", "=", template.id).execute();
    };
    afterEach(async () => {
      const { findStyle } = await import("@/server/crm/styles");
      await setBody(findStyle(KEY)!.body);
    });

    it("refuses a voucher or a link when the owner saves it, and saves a clean edit", async () => {
      const { saveStyleText } = await import("@/server/crm/styles");
      const save = (body: string) => saveStyleText(crmDb(db), MERCHANT, { key: KEY, channel: "whatsapp", subject: null, body }, { provider: "openwa" });
      const base = "Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya.";
      await expect(save(`${base} Pakai {{kode_voucher}} ya.`)).rejects.toThrow("Struk tidak boleh berisi promo atau link.");
      await expect(save(`${base} Pesan lagi di wa.me/6281234567890 ya.`)).rejects.toThrow("Struk tidak boleh berisi promo atau link.");
      await expect(save(`${base} Sampai jumpa lagi.`)).resolves.toMatchObject({ body: `${base} Sampai jumpa lagi.` });
    });

    it("sends the default struk, and warns, when a saved text carries a voucher or a link", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      warned.length = 0;
      // Saved before the rule, straight into the row.
      await setBody("Makasih! Struk {{no_pesanan}} di {{link}}. Pakai {{kode_voucher}} di https://promo.example ya.");
      const id = await counterOrder();
      expect(await call("POST", `orders/${id}/receipt`, { phone: "081234567850" })).toMatchObject({ receipt: "queued" });
      const [row] = await rows(id);
      expect((await receipts(id)).map((m) => m.body)).toEqual([DEFAULT(await orderNo(id), row.token)]);
      expect(warned).toEqual([[expect.stringContaining("struk"), expect.objectContaining({ service: "crm", tags: expect.objectContaining({ style_key: KEY }) })]]);
    });

    it("sends the default struk for a saved bare domain too, as QA's A032 carried (Q-1)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      warned.length = 0;
      await setBody("Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya. Promo di bit.ly/promo10");
      const id = await counterOrder();
      await call("POST", `orders/${id}/receipt`, { phone: "081234567852" });
      const [row] = await rows(id);
      expect((await receipts(id)).map((m) => m.body)).toEqual([DEFAULT(await orderNo(id), row.token)]);
      expect(warned).toHaveLength(1);
    });

    it("sends the owner's clean edit as written, with no warning", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      warned.length = 0;
      await setBody("Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya. Sampai jumpa lagi.");
      const id = await counterOrder();
      await call("POST", `orders/${id}/receipt`, { phone: "081234567851" });
      const [row] = await rows(id);
      expect((await receipts(id)).map((m) => m.body)).toEqual([`${DEFAULT(await orderNo(id), row.token)} Sampai jumpa lagi.`]);
      expect(warned).toEqual([]);
    });
  });

  describe("the receipt page", () => {
    it("shows only the receipt, behind the token and the merchant's own address", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await counterOrder();
      await call("POST", `orders/${id}/receipt`, { phone: "081234567896" });
      const [row] = await rows(id);
      const receipt = await getCounterReceipt(db, "nostro-cafe", row.token);
      expect(receipt).toMatchObject({ phoneMasked: "+62 812-****-7896", order: { id, grandTotal: 40_000, paymentStatus: "paid" } });
      expect(receipt!.order.items).toEqual([expect.objectContaining({ name: "Kopi Struk", qty: 2, lineTotal: 40_000 })]);
      // Nothing about the cashier or the member: no staff name, no points, no full number.
      expect(JSON.stringify(receipt)).not.toMatch(/Budi|6281234567896|points|poin/i);
      expect(await getCounterReceipt(db, "another-merchant", row.token)).toBeNull();
      expect(await getCounterReceipt(db, "nostro-cafe", `${row.token.slice(0, -1)}x`)).toBeNull();
      expect(await getCounterReceipt(db, "nostro-cafe", "short")).toBeNull();
    });
  });

  describe("from a web order", () => {
    const snapshot = (id: string, webReceipts: boolean) => buildOrderSnapshot(db, id, undefined, { webReceipts, now: NOON });

    it("sends nothing while an order placed to pay at the counter is unpaid, and the status page once it is paid (#595, B)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await webOrder("081234567897");
      // A struk is proof of payment: no message at all before the order is paid.
      expect((await snapshot(id, true))!.receipts).toEqual([]);
      await relayOrderEvents(db, NOON);
      expect(await receipts(id)).toEqual([]);
      await pay(id);
      const snap = await snapshot(id, true);
      expect(snap!.receipts).toEqual([{ phone: "+6281234567897", link: `${BASE}/order/nostro-cafe/status/${id}` }]);
      await applyOrderSnapshot(crmDb(db), snap!, NOON, { rewardOnSale: ALWAYS_ON_SALE });
      await applyOrderSnapshot(crmDb(db), snap!, NOON, { rewardOnSale: ALWAYS_ON_SALE });
      expect(await receipts(id)).toEqual([expect.objectContaining({ purpose: "transactional", to_address: "+6281234567897", body: expect.stringContaining(`/order/nostro-cafe/status/${id} ya.`) })]);
      // Only to the number on the order itself, and with no points balance (PM ordering, #592).
      const order = await db.selectFrom("orders").select("customer_phone").where("id", "=", id).executeTakeFirstOrThrow();
      expect((await receipts(id)).map((m) => m.to_address)).toEqual([order.customer_phone]);
      expect((await receipts(id))[0]!.body).not.toMatch(/poin|point|saldo/i);
    });

    it("tells the cashier a web order's struk was asked for already, when Counter sends it again to the same number (QA on #592)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await webOrder("081234567860");
      await pay(id);
      await relayOrderEvents(db, NOON);
      // Sent by the dispatcher in the meantime.
      await db.updateTable("crm_messages").set({ status: "sent" }).where("dedupe_key", "=", `receipt:${id}:+6281234567860`).execute();
      expect(await call("POST", `orders/${id}/receipt`, { phone: "081234567860" })).toMatchObject({ receipt: "already_sent" });
      expect(await rows(id)).toEqual([]);
      expect(await receipts(id)).toHaveLength(1);
    });

    it("follows the setting now that Studio shows it, and sends nothing when it is hidden again", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await webOrder("081234567898");
      await pay(id);
      expect((await buildOrderSnapshot(db, id, undefined, { now: NOON }))!.receipts).toEqual([{ phone: "+6281234567898", link: `${BASE}/order/nostro-cafe/status/${id}` }]);
      expect((await snapshot(id, false))!.receipts).toEqual([]);
      // The win-campaign path skips the receipt lookups altogether (review of #592).
      expect((await buildOrderSnapshot(db, id, undefined, { now: NOON, receipts: false }))!.receipts).toEqual([]);
    });

    it("sends nothing without a number, to a store that chose another channel, for an old order or a test order", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      expect((await snapshot(await webOrder(null), true))!.receipts).toEqual([]);

      const id = await webOrder("081234567899");
      await pay(id);
      expect((await buildOrderSnapshot(db, id, undefined, { webReceipts: true, now: new Date(NOON.getTime() + 2 * 86_400_000) }))!.receipts).toEqual([]);
      await db.insertInto("store_settings").values({ store_id: STORE, receipt_channel: "none" }).onConflict((oc) => oc.column("store_id").doUpdateSet({ receipt_channel: "none" })).execute();
      expect((await snapshot(id, true))!.receipts).toEqual([]);
      // A stored "Email" (no longer offered, #592) sends nothing, like "Tidak dikirim", and stays stored.
      await db.updateTable("store_settings").set({ receipt_channel: "email" }).where("store_id", "=", STORE).execute();
      expect((await snapshot(id, true))!.receipts).toEqual([]);
      await db.updateTable("store_settings").set({ receipt_channel: null }).where("store_id", "=", STORE).execute();

      const pass = await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON);
      expect(await snapshot(await webOrder("081234567890", { testToken: pass.token }), true)).toBeNull();
    });

    it("sends no struk for a table bill, paid or not, until a bill receipt page exists (#598)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).executeTakeFirstOrThrow();
      const session = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, status: "open" }).returning("id").executeTakeFirstOrThrow();
      const onBill = async (phone: string | null, minutes: number) => {
        const id = await webOrder(phone);
        await db
          .updateTable("orders")
          .set({ source: "qr_table", table_session_id: session.id, payment_status: "on_bill", placed_at: new Date(NOON.getTime() - minutes * 60_000) })
          .where("id", "=", id)
          .execute();
        return id;
      };
      const first = await onBill("081234567801", 30);
      const second = await onBill("081234567802", 20);
      const third = await onBill("081234567804", 10);
      const due = async () => Promise.all([first, second, third].map(async (id) => (await snapshot(id, true))!.receipts));

      // Open, then paid in full and closed: never a struk that shows one order of the bill. Hermes's
      // probe (review 5599799705): three orders, all paid, the bill paid. No message for any of them.
      expect(await due()).toEqual([[], [], []]);
      for (const id of [first, second, third]) await pay(id);
      await db.updateTable("table_sessions").set({ status: "paid" }).where("id", "=", session.id).execute();
      expect(await due()).toEqual([[], [], []]);
      await relayOrderEvents(db, NOON);
      await db.updateTable("table_sessions").set({ status: "closed", closed_at: NOON }).where("id", "=", session.id).execute();
      expect(await due()).toEqual([[], [], []]);
      await relayOrderEvents(db, NOON);
      // The cashier's tap on an order of the bill queues nothing either, and says so.
      expect(await call("POST", `orders/${first}/receipt`, { phone: "081234567801" })).toMatchObject({ receipt: "table_bill" });
      expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", first).executeTakeFirstOrThrow()).customer_phone).toBe("+6281234567801");
      expect(await rows(first)).toEqual([]);
      const queued = await db
        .selectFrom("crm_messages")
        .select("dedupe_key")
        .where("merchant_id", "=", MERCHANT)
        .where((eb) => eb.or([first, second, third].map((id) => eb("dedupe_key", "like", `receipt:${id}:%`))))
        .execute();
      expect(queued).toEqual([]);

      // An order on its own, paid, still gets its struk: per-order receipts stay.
      const alone = await webOrder("081234567803");
      await pay(alone);
      expect((await snapshot(alone, true))!.receipts).toEqual([{ phone: "+6281234567803", link: `${BASE}/order/nostro-cafe/status/${alone}` }]);
    });

    it("tells checkout to say so only when the store sends by WhatsApp and WhatsApp can send", async () => {
      const { guestCheckoutRules } = await import("@/server/order/menu");
      vi.stubEnv("ORDER_BASE_URL", BASE);
      expect((await guestCheckoutRules(db, STORE)).whatsAppReceipt).toBe(true);
      vi.stubEnv("CRM_MESSAGE_SENDER", "off");
      expect((await guestCheckoutRules(db, STORE)).whatsAppReceipt).toBe(false);
      vi.unstubAllEnvs();
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await db.insertInto("store_settings").values({ store_id: STORE, receipt_channel: "email" }).onConflict((oc) => oc.column("store_id").doUpdateSet({ receipt_channel: "email" })).execute();
      expect((await guestCheckoutRules(db, STORE)).whatsAppReceipt).toBe(false);
      await db.updateTable("store_settings").set({ receipt_channel: null }).where("store_id", "=", STORE).execute();
    });

    it("writes in Formal when the merchant's first-order thank-you is Formal", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const { ensureStyleTemplate } = await import("@/server/crm/styles");
      const formal = await ensureStyleTemplate(crmDb(db), MERCHANT, "auto.first_order.formal");
      await db
        .insertInto("crm_automations")
        .values({ merchant_id: MERCHANT, trigger: "first_order", name: "Terima kasih", template_id: formal.id, is_active: true })
        .execute();
      const id = await webOrder("081234567880");
      await pay(id);
      await applyOrderSnapshot(crmDb(db), (await snapshot(id, true))!, NOON, { rewardOnSale: ALWAYS_ON_SALE });
      expect((await receipts(id))[0].body).toMatch(/^Terima kasih atas pesanan Anda di Nostro Cafe Tebet\. Struk pesanan .+ sebesar Rp40\.000 dapat dilihat di https:\/\/order\.example\.com\/order\/nostro-cafe\/status\/.+\. Terima kasih\.$/);
    });
  });
});

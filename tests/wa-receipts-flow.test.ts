import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { ALWAYS_ON_SALE } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const warned = vi.hoisted(() => [] as unknown[][]);
const failed = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/server/telemetry/posthog", async (original) => ({
  ...(await original<typeof import("@/server/telemetry/posthog")>()),
  captureServerMessage: (...args: unknown[]) => void warned.push(args),
  captureServerError: (...args: unknown[]) => void failed.push(args),
}));

const { parseGuestOrderInput, placeGuestOrder } = await import("@/server/order/place");
const { createTestPass, recomputeTableSession } = await import("@/server/order/test-orders");
const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { hashPassword } = await import("@/server/auth/password");
const { buildOrderSnapshot, relayOrderEvents, sweepBillReceipts } = await import("@/server/crm-bridge");
const { applyOrderSnapshot } = await import("@/server/crm/orders");
const { crmDb } = await import("@/server/crm/db");
const { getReceipt } = await import("@/server/receipts/read");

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
  /** The short link a struk carries (#690): to the order's status page, or to the receipt row with this token. */
  const short = async (orderId: string, token?: string) => {
    const q = db.selectFrom("short_links as l").leftJoin("order_receipts as r", "r.id", "l.receipt_id").select("l.code").where("l.order_id", "=", orderId);
    const { code } = await (token ? q.where("r.token", "=", token) : q.where("l.receipt_id", "is", null)).executeTakeFirstOrThrow();
    return `${BASE}/order/nostro-cafe/s/${code}`;
  };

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

  /**
   * "Balas pesan tamu di WhatsApp" decides whether a struk carries "Balas POIN" and the request for consent
   * (ADR-091, part e). Most cases are about the struk itself, so they start with it off; the cases of part e turn it on.
   */
  const repliesSwitch = async (on: boolean) => {
    await crmDb(db).insertInto("crm_programs").values({ merchant_id: MERCHANT }).onConflict((oc) => oc.column("merchant_id").doNothing()).execute();
    await db.updateTable("crm_programs").set({ wa_replies_on: on }).where("merchant_id", "=", MERCHANT).execute();
  };
  beforeEach(() => repliesSwitch(false));

  afterAll(async () => {
    await db?.destroy();
  });

  describe("at Counter", () => {
    it("queues one receipt to the typed number, links it to a token page, and attaches the number for points", async () => {
      await repliesSwitch(true);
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
          body: `Makasih sudah mampir ke Nostro Cafe Tebet! Struk pesanan ${order.order_no} (Rp40.000) bisa dilihat di ${await short(id, row.token)} ya.\nBalas POIN untuk cek poin.\nMau terima kabar dari Nostro Cafe Tebet? Balas YA.`,
          dedupe_key: `receipt:${id}:+6281234567890`,
        },
      ]);
      // The number collects the order's points like the cart's "No. HP pelanggan (poin)".
      const crmOrder = await db.selectFrom("crm_orders").select("customer_id").where("source_order_id", "=", id).executeTakeFirstOrThrow();
      expect(crmOrder.customer_id).not.toBeNull();
    });

    it("part e: the struk asks for consent only a guest without WhatsApp promo consent, and says POIN only in points mode", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await repliesSwitch(true);
      const send = async () => {
        const id = await counterOrder();
        await call("POST", `orders/${id}/receipt`, { phone: "0812 3456 7890" });
        await relayOrderEvents(db, NOON);
        return db.selectFrom("crm_messages").select(["body", "consent_ask"]).where("dedupe_key", "like", `receipt:${id}:%`).executeTakeFirstOrThrow();
      };
      const asked = await send();
      expect(asked.consent_ask).toBe(true);
      expect(asked.body).toMatch(/\nBalas POIN untuk cek poin\.\nMau terima kabar dari .+\? Balas YA\.$/);
      // The guest consents: the line goes, and the row does not claim to have asked.
      const customer = await db.selectFrom("crm_identities").select("customer_id").where("merchant_id", "=", MERCHANT).where("value", "=", "+6281234567890").executeTakeFirstOrThrow();
      await db.insertInto("crm_consents").values({ merchant_id: MERCHANT, customer_id: customer.customer_id, channel: "whatsapp", purpose: "marketing", granted: true, source: "checkout", recorded_at: NOON }).execute();
      const consenting = await send();
      expect(consenting.consent_ask).toBe(false);
      expect(consenting.body).toMatch(/\nBalas POIN untuk cek poin\.$/);
      expect(consenting.body).not.toContain("Balas YA");
      // A guest who said BERHENTI is not asked again (owner, 4 Nov): the latest row is a withdrawal.
      await db.insertInto("crm_consents").values({ merchant_id: MERCHANT, customer_id: customer.customer_id, channel: "whatsapp", purpose: "marketing", granted: false, source: "unsubscribe", recorded_at: new Date(NOON.getTime() + 1000) }).execute();
      const stopped = await send();
      expect(stopped.consent_ask).toBe(false);
      expect(stopped.body).not.toContain("Balas YA");
      await db.deleteFrom("crm_consents").where("merchant_id", "=", MERCHANT).where("source", "=", "unsubscribe").execute();
      await db.deleteFrom("crm_consents").where("merchant_id", "=", MERCHANT).where("source", "=", "checkout").execute();
      // Stamp mode says STEMPEL instead of POIN, never both (PM CRM, 4 Nov); the switch off: neither line.
      await db.updateTable("crm_programs").set({ mode: "stamps" }).where("merchant_id", "=", MERCHANT).execute();
      const stamps = (await send()).body as string;
      expect(stamps).toMatch(/\nBalas STEMPEL untuk cek stempel\.\nMau terima kabar dari .+\? Balas YA\.$/);
      expect(stamps).not.toContain("Balas POIN");
      await db.updateTable("crm_programs").set({ mode: "points" }).where("merchant_id", "=", MERCHANT).execute();
      await repliesSwitch(false);
      const quiet = await send();
      expect(quiet.body).not.toMatch(/Balas (POIN|YA)/);
      await db.deleteFrom("crm_consents").where("merchant_id", "=", MERCHANT).where("source", "=", "checkout").execute();
    });

    it("#606: paid from Pesanan, sends to the number already on the order and names it only masked", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await counterOrder();
      await db.updateTable("orders").set({ customer_phone: "+6281234567860" }).where("id", "=", id).execute();
      const answer = await call("POST", `orders/${id}/receipt`, { orderPhone: true });
      expect(answer).toEqual({ orderId: id, phone: "+62 812-****-7860", receipt: "queued" });
      expect(JSON.stringify(answer)).not.toContain("81234567860");
      expect((await rows(id)).map((r) => r.phone)).toEqual(["+6281234567860"]);
      const bare = await counterOrder();
      for (const body of [{ orderPhone: true }, {}]) {
        const refused = await request("POST", `orders/${bare}/receipt`, body);
        expect(`${refused.status}:${refused.json.error.code}`).toBe("400:invalid_input");
      }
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
    const DEFAULT = (orderNo: string, link: string) =>
      `Makasih sudah mampir ke Nostro Cafe Tebet! Struk pesanan ${orderNo} (Rp40.000) bisa dilihat di ${link} ya.`;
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
      (await import("@/server/crm/receipts")).forgetReceiptWarnings();
      // Saved before the rule, straight into the row.
      await setBody("Makasih! Struk {{no_pesanan}} di {{link}}. Pakai {{kode_voucher}} di https://promo.example ya.");
      const id = await counterOrder();
      expect(await call("POST", `orders/${id}/receipt`, { phone: "081234567850" })).toMatchObject({ receipt: "queued" });
      const [row] = await rows(id);
      expect((await receipts(id)).map((m) => m.body)).toEqual([DEFAULT(await orderNo(id), await short(id, row.token))]);
      expect(warned).toEqual([[expect.stringContaining("struk"), expect.objectContaining({ service: "crm", tags: expect.objectContaining({ style_key: KEY }) })]]);
    });

    it("warns at most once an hour per saved text (review 5600712399, minor 3)", async () => {
      const { warnOnce } = await import("@/server/crm/receipts");
      const calls: string[] = [];
      const t0 = Date.parse("2026-10-21T08:00:00Z");
      warnOnce("tpl-unit-a", () => calls.push("a"), t0);
      warnOnce("tpl-unit-a", () => calls.push("a"), t0 + 59 * 60_000);
      warnOnce("tpl-unit-b", () => calls.push("b"), t0 + 60_000);
      warnOnce("tpl-unit-a", () => calls.push("a"), t0 + 60 * 60_000);
      expect(calls).toEqual(["a", "b", "a"]);
    });

    it("warns once per bad text, not once per struk (review 5600712399)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      warned.length = 0;
      (await import("@/server/crm/receipts")).forgetReceiptWarnings();
      await setBody("Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya. Info di t.me/nostrocafe");
      for (const phone of ["081234567853", "081234567854", "081234567855"]) {
        const id = await counterOrder();
        expect(await call("POST", `orders/${id}/receipt`, { phone })).toMatchObject({ receipt: "queued" });
      }
      expect(warned).toHaveLength(1);
    });

    it("sends the default struk for a saved bare domain too, as QA's A032 carried (Q-1)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      warned.length = 0;
      (await import("@/server/crm/receipts")).forgetReceiptWarnings();
      await setBody("Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya. Promo di bit.ly/promo10");
      const id = await counterOrder();
      await call("POST", `orders/${id}/receipt`, { phone: "081234567852" });
      const [row] = await rows(id);
      expect((await receipts(id)).map((m) => m.body)).toEqual([DEFAULT(await orderNo(id), await short(id, row.token))]);
      expect(warned).toHaveLength(1);
    });

    it("sends the owner's clean edit as written, with no warning", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      warned.length = 0;
      (await import("@/server/crm/receipts")).forgetReceiptWarnings();
      await setBody("Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya. Sampai jumpa lagi.");
      const id = await counterOrder();
      await call("POST", `orders/${id}/receipt`, { phone: "081234567851" });
      const [row] = await rows(id);
      expect((await receipts(id)).map((m) => m.body)).toEqual([`${DEFAULT(await orderNo(id), await short(id, row.token))} Sampai jumpa lagi.`]);
      expect(warned).toEqual([]);
    });
  });

  describe("the struk's state table (ADR-071 amendment, owner's ordering on #592)", () => {
    /*
     * One test, one entry per row of the table in docs/DECISIONS.md. Each row sets the state up, does
     * what the row says (a cashier's tap, or the relay applying the order again), and checks the answer
     * and every side effect: the order's number, the receipt row and its token, the messages.
     */
    // One test walks every row of the table (±300 lines of steps), so it outgrows the 30 s default on a slow CI runner (timed out twice on #736).
    it("gives each state and entry point the table's answer and side effect", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const KEY_PHONE = (n: number) => `0812999900${String(n).padStart(2, "0")}`;
      const e164 = (phone: string) => `+62${phone.slice(1)}`;
      const key = (id: string, phone: string) => `receipt:${id}:${e164(phone)}`;
      const message = (id: string, phone: string) =>
        db.selectFrom("crm_messages").select(["id", "status", "attempts", "error", "suppressed_reason", "body", "dedupe_key"]).where("merchant_id", "=", MERCHANT).where("dedupe_key", "=", key(id, phone)).executeTakeFirst();
      const setMessage = (id: string, phone: string, values: Record<string, unknown>) =>
        db.updateTable("crm_messages").set(values).where("merchant_id", "=", MERCHANT).where("dedupe_key", "=", key(id, phone)).execute();
      const tap = async (id: string, phone: string, idempotencyKey?: string) => {
        const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken, authorization: `Bearer ${session}`, "idempotency-key": idempotencyKey ?? randomUUID() };
        const req = new Request(`http://counter.test/api/counter/v1/orders/${id}/receipt`, { method: "POST", headers, body: JSON.stringify({ phone }) });
        const response = await handleCounterRequest(db, req, ["orders", id, "receipt"], { now: NOON, orderBaseUrl: null });
        const json = (await response.json()) as { data?: Loose; error?: Loose };
        return json.data?.receipt ?? `error:${json.error?.details?.reason}`;
      };
      const phoneOf = async (id: string) => (await db.selectFrom("orders").select("customer_phone").where("id", "=", id).executeTakeFirstOrThrow()).customer_phone;
      const relayAgain = async (id: string, now = NOON) => {
        const snap = await buildOrderSnapshot(db, id, undefined, { webReceipts: true, now });
        if (snap) await applyOrderSnapshot(crmDb(db), snap, now, { rewardOnSale: ALWAYS_ON_SALE });
        return snap?.receipts ?? [];
      };
      const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).executeTakeFirstOrThrow();
      let n = 0;
      const rowsChecked: string[] = [];

      const cases: { row: string; run: () => Promise<void> }[] = [
        // ---- The order: may it carry a struk at all? Same gate for the cashier and the relay.
        { row: "G1 test order", run: async () => {
          const pass = await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON);
          const p = KEY_PHONE(++n); const id = await webOrder(p, { testToken: pass.token });
          await db.updateTable("orders").set({ payment_status: "paid", paid_at: NOON }).where("id", "=", id).execute();
          expect(await relayAgain(id)).toEqual([]);
          expect(await tap(id, p)).toBe("error:test_order");
          expect(await rows(id)).toEqual([]);
          expect(await message(id, p)).toBeUndefined();
        } },
        { row: "G2 not paid", run: async () => {
          const id = await webOrder(KEY_PHONE(++n)); const p = KEY_PHONE(n);
          expect(await relayAgain(id)).toEqual([]);
          expect(await tap(id, p)).toBe("error:not_paid");
          expect(await message(id, p)).toBeUndefined();
        } },
        { row: "G3 refunded in full", run: async () => {
          const id = await webOrder(KEY_PHONE(++n)); const p = KEY_PHONE(n);
          await db.updateTable("orders").set({ payment_status: "refunded", paid_at: NOON }).where("id", "=", id).execute();
          expect(await relayAgain(id)).toEqual([]);
          expect(await tap(id, p)).toBe("error:refunded");
          expect(await message(id, p)).toBeUndefined();
        } },
        { row: "G4 refunded in part: still paid", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          await db.updateTable("orders").set({ payment_status: "partially_refunded" }).where("id", "=", id).execute();
          expect(await tap(id, p)).toBe("queued");
          expect(await message(id, p)).toMatchObject({ status: "queued" });
        } },
        { row: "G5 cancelled, paid", run: async () => {
          const id = await webOrder(KEY_PHONE(++n)); const p = KEY_PHONE(n);
          await db.updateTable("orders").set({ payment_status: "paid", paid_at: NOON, status: "cancelled" }).where("id", "=", id).execute();
          expect(await relayAgain(id)).toEqual([]);
          expect(await tap(id, p)).toBe("error:cancelled");
          expect(await message(id, p)).toBeUndefined();
        } },
        { row: "G5b expired, paid: its own answer (QA W-5)", run: async () => {
          const id = await webOrder(KEY_PHONE(++n)); const p = KEY_PHONE(n);
          await db.updateTable("orders").set({ payment_status: "paid", paid_at: NOON, status: "expired" }).where("id", "=", id).execute();
          expect(await relayAgain(id)).toEqual([]);
          const refused = await request("POST", `orders/${id}/receipt`, { phone: p });
          expect(refused.json.error).toMatchObject({ code: "invalid_state", message: "Pesanan ini kedaluwarsa, struk tidak dikirim.", details: { reason: "expired" } });
          expect(await message(id, p)).toBeUndefined();
        } },
        { row: "G6 WhatsApp off, then back on", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          vi.stubEnv("CRM_MESSAGE_SENDER", "off");
          expect(await tap(id, p)).toBe("unavailable");
          expect(await phoneOf(id)).toBe(e164(p));
          expect(await rows(id)).toEqual([]);
          vi.stubEnv("CRM_MESSAGE_SENDER", "");
          // Nothing is sent late on its own; the cashier's tap now sends it.
          await relayOrderEvents(db, NOON);
          expect(await message(id, p)).toBeUndefined();
          expect(await tap(id, p)).toBe("queued");
        } },
        { row: "G6w web order paid while WhatsApp is off: sent on an order event within 24 hours of payment, never after (PM ordering, W-1)", run: async () => {
          const HOUR = 3_600_000;
          const early = KEY_PHONE(++n); const late = KEY_PHONE(++n);
          const within = await webOrder(early); const past = await webOrder(late);
          await pay(within); await pay(past);
          vi.stubEnv("CRM_MESSAGE_SENDER", "off");
          expect(await relayAgain(within)).toEqual([]);
          expect(await relayAgain(past)).toEqual([]);
          vi.stubEnv("CRM_MESSAGE_SENDER", "");
          // WhatsApp back; the next order event comes just inside, and just past, a day after payment.
          expect(await relayAgain(within, new Date(NOON.getTime() + 24 * HOUR - 60_000))).toEqual([{ phone: e164(early), link: await short(within) }]);
          expect(await message(within, early)).toMatchObject({ status: "queued" });
          expect(await relayAgain(past, new Date(NOON.getTime() + 24 * HOUR + 60_000))).toEqual([]);
          expect(await message(past, late)).toBeUndefined();
        } },
        { row: "G7 on a table's bill", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          const bill = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, status: "open" }).returning("id").executeTakeFirstOrThrow();
          await db.updateTable("orders").set({ table_session_id: bill.id }).where("id", "=", id).execute();
          expect(await tap(id, p)).toBe("table_bill");
          expect(await phoneOf(id)).toBe(e164(p));
          expect(await relayAgain(id)).toEqual([]);
          expect(await message(id, p)).toBeUndefined();
          await db.updateTable("table_sessions").set({ status: "closed", closed_at: NOON }).where("id", "=", bill.id).execute();
        } },
        { row: "G7b a table's bill paid in full", run: async () => {
          const p = KEY_PHONE(++n); const id = await webOrder(p);
          const bill = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, status: "paid" }).returning("id").executeTakeFirstOrThrow();
          await db.updateTable("orders").set({ source: "qr_table", table_session_id: bill.id, payment_status: "paid", paid_at: NOON }).where("id", "=", id).execute();
          // The relay queues the bill's one struk, with a token link; the cashier's tap on the order still sends nothing.
          expect(await relayAgain(id)).toEqual([{ phone: e164(p), link: expect.stringMatching(/^https:\/\/order\.example\.com\/order\/nostro-cafe\/s\/[A-Za-z0-9]{12}$/), bill: expect.objectContaining({ total: expect.any(Number) }) }]);
          expect(await message(id, p)).toMatchObject({ status: "queued" });
          expect(await tap(id, p)).toBe("table_bill");
          expect(await rows(id)).toHaveLength(1);
          await db.updateTable("table_sessions").set({ status: "closed", closed_at: NOON }).where("id", "=", bill.id).execute();
        } },

        // ---- The cashier's tap, by the message this order has for the number.
        { row: "C1 no message, no receipt row: first tap", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          expect(await tap(id, p)).toBe("queued");
          const [row] = await rows(id);
          expect((await message(id, p))!.body).toContain(await short(id, row!.token));
        } },
        { row: "C2 receipt row with no message (an old tap): queued again, same token", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          await tap(id, p);
          const [before] = await rows(id);
          const link = await short(id, before!.token);
          await db.deleteFrom("crm_messages").where("dedupe_key", "=", key(id, p)).execute();
          await db.updateTable("order_receipts").set({ created_at: new Date(NOON.getTime() - 3 * 86_400_000) }).where("id", "=", before!.id).execute();
          expect(await tap(id, p)).toBe("queued");
          const [after] = await rows(id);
          expect(after).toMatchObject({ id: before!.id, token: before!.token, created_at: NOON });
          // The same short link too: a resend makes no new code (#690).
          expect((await message(id, p))!.body).toContain(link);
        } },
        { row: "C3 queued, being sent, sent, delivered, read: already_sent, untouched", run: async () => {
          for (const state of [{ status: "queued" }, { status: "queued", claimed_at: NOON }, { status: "sent" }, { status: "delivered" }, { status: "read" }]) {
            const id = await counterOrder(); const p = KEY_PHONE(++n);
            await tap(id, p);
            await setMessage(id, p, state);
            const before = await message(id, p);
            expect(await tap(id, p), JSON.stringify(state)).toBe("already_sent");
            expect(await message(id, p)).toEqual(before);
          }
        } },
        { row: "C4 failed: the same message queued again, same token", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          await tap(id, p);
          const [row] = await rows(id);
          const before = await message(id, p);
          await setMessage(id, p, { status: "failed", attempts: 5, error: "session down", provider_message_id: `gone-${id}` });
          expect(await tap(id, p)).toBe("queued");
          expect(await message(id, p)).toMatchObject({ id: before!.id, status: "queued", attempts: 0, error: null, body: before!.body });
          expect(await rows(id)).toEqual([expect.objectContaining({ id: row!.id, token: row!.token })]);
          // Asked again right away: it is on its way now.
          expect(await tap(id, p)).toBe("already_sent");
        } },
        { row: "C4b failed, then the guest erased: unavailable, not queued (Hermes's probe, review 5601641416)", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          await tap(id, p);
          await setMessage(id, p, { status: "failed", attempts: 5, error: "session down" });
          const crm = await db.selectFrom("crm_orders").select("customer_id").where("source_order_id", "=", id).executeTakeFirstOrThrow();
          const { eraseCustomer } = await import("@/server/crm/customers");
          await eraseCustomer(crmDb(db), MERCHANT, crm.customer_id!, null, NOON);
          const before = await message(id, p);
          expect(before).toMatchObject({ status: "failed", body: null });
          const [row] = await rows(id);
          expect(await tap(id, p)).toBe("unavailable");
          // Nothing moved: the failed row keeps its key, no new message, the receipt row as it was.
          expect(await message(id, p)).toEqual(before);
          expect(await receipts(id)).toHaveLength(1);
          expect(await rows(id)).toEqual([row]);
        } },
        { row: "C4c failed, then its template no longer approved: unavailable, not queued (review 5601641416)", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          await tap(id, p);
          await setMessage(id, p, { status: "failed", attempts: 5 });
          const before = await message(id, p);
          const { template_id } = await db.selectFrom("crm_messages").select("template_id").where("id", "=", before!.id).executeTakeFirstOrThrow();
          await db.updateTable("crm_message_templates").set({ approval_status: "pending" }).where("id", "=", template_id).execute();
          try {
            expect(await tap(id, p)).toBe("unavailable");
          } finally {
            await db.updateTable("crm_message_templates").set({ approval_status: "approved" }).where("id", "=", template_id).execute();
          }
          expect(await message(id, p)).toEqual(before);
          expect(await receipts(id)).toHaveLength(1);
          // Approved again: the same message goes back in the queue.
          expect(await tap(id, p)).toBe("queued");
          expect(await message(id, p)).toMatchObject({ id: before!.id, status: "queued" });
        } },
        { row: "C5 failed web struk: queued again with its status link", run: async () => {
          const p = KEY_PHONE(++n); const id = await webOrder(p);
          await pay(id);
          await relayAgain(id);
          await setMessage(id, p, { status: "failed", attempts: 5 });
          expect(await tap(id, p)).toBe("queued");
          expect(await message(id, p)).toMatchObject({ status: "queued", body: expect.stringContaining(await short(id)) });
          expect(await rows(id)).toEqual([]);
        } },
        { row: "C6 held back, reason gone: tried again, the old row kept aside", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          await tap(id, p);
          const old = await message(id, p);
          await setMessage(id, p, { status: "suppressed", suppressed_reason: "template_not_approved" });
          expect(await tap(id, p)).toBe("queued");
          expect(await message(id, p)).toMatchObject({ status: "queued" });
          const aside = await db.selectFrom("crm_messages").select(["status", "dedupe_key"]).where("id", "=", old!.id).executeTakeFirstOrThrow();
          expect(aside).toEqual({ status: "suppressed", dedupe_key: `${key(id, p)}:held:${old!.id}` });
        } },
        { row: "C7 held back, reason still there: unavailable, nothing changed", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          await tap(id, p);
          const crm = await db.selectFrom("crm_orders").select("customer_id").where("source_order_id", "=", id).executeTakeFirstOrThrow();
          await setMessage(id, p, { status: "suppressed", suppressed_reason: "customer_inactive" });
          const before = await message(id, p);
          const [row] = await rows(id);
          await db.updateTable("crm_customers").set({ status: "erased" }).where("id", "=", crm.customer_id!).execute();
          try {
            expect(await tap(id, p)).toBe("unavailable");
          } finally {
            await db.updateTable("crm_customers").set({ status: "active" }).where("id", "=", crm.customer_id!).execute();
          }
          expect(await message(id, p)).toEqual(before);
          expect(await rows(id)).toEqual([row]);
        } },
        { row: "C8 CRM error: failed, only the number kept", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n);
          await sql`CREATE FUNCTION zz_break2() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'crm down'; END $$`.execute(db);
          await sql`CREATE TRIGGER zz_break2 BEFORE INSERT ON crm_messages FOR EACH ROW EXECUTE FUNCTION zz_break2()`.execute(db);
          try {
            expect(await tap(id, p)).toBe("failed");
          } finally {
            await sql`DROP TRIGGER zz_break2 ON crm_messages`.execute(db);
            await sql`DROP FUNCTION zz_break2()`.execute(db);
          }
          expect(await phoneOf(id)).toBe(e164(p));
          expect(await rows(id)).toEqual([]);
          expect(await tap(id, p)).toBe("queued");
        } },
        { row: "C9 another number: its own struk, the first untouched", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n); const q = KEY_PHONE(++n);
          await tap(id, p);
          const first = await message(id, p);
          expect(await tap(id, q)).toBe("queued");
          expect(await message(id, p)).toEqual(first);
          expect(await phoneOf(id)).toBe(e164(q));
        } },
        { row: "C10 the same tap twice (one idempotency key): one answer, one struk", run: async () => {
          const id = await counterOrder(); const p = KEY_PHONE(++n); const same = randomUUID();
          expect(await tap(id, p, same)).toBe("queued");
          expect(await tap(id, p, same)).toBe("queued");
          expect(await receipts(id)).toHaveLength(1);
        } },

        // ---- The relay: every order event applies the order again.
        { row: "R1 web or QR order paid: the status page struk, once", run: async () => {
          const p = KEY_PHONE(++n); const id = await webOrder(p);
          await pay(id);
          await relayAgain(id);
          await relayAgain(id);
          expect(await receipts(id)).toEqual([expect.objectContaining({ status: "queued", to_address: e164(p) })]);
        } },
        { row: "R2 a message in any state: the relay keeps it, never revives it", run: async () => {
          for (const state of [{ status: "failed" }, { status: "suppressed", suppressed_reason: "template_not_approved" }, { status: "sent" }]) {
            const p = KEY_PHONE(++n); const id = await webOrder(p);
            await pay(id);
            await relayAgain(id);
            await setMessage(id, p, state);
            const before = await message(id, p);
            await relayAgain(id);
            expect(await message(id, p), state.status).toEqual(before);
            expect(await receipts(id)).toHaveLength(1);
          }
        } },
        { row: "R3 paid a day after it was placed: still due, counted from payment", run: async () => {
          const p = KEY_PHONE(++n); const id = await webOrder(p);
          await db.updateTable("orders").set({ placed_at: new Date(NOON.getTime() - 3 * 86_400_000), payment_status: "paid", paid_at: NOON }).where("id", "=", id).execute();
          expect(await relayAgain(id)).toEqual([{ phone: e164(p), link: await short(id) }]);
        } },
        { row: "R4 paid more than a day ago: not sent late", run: async () => {
          const p = KEY_PHONE(++n); const id = await webOrder(p);
          await db.updateTable("orders").set({ payment_status: "paid", paid_at: new Date(NOON.getTime() - 2 * 86_400_000) }).where("id", "=", id).execute();
          expect(await relayAgain(id)).toEqual([]);
          expect(await receipts(id)).toEqual([]);
        } },
      ];
      for (const c of cases) {
        try {
          await c.run();
        } catch (error) {
          throw new Error(`${c.row}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          vi.unstubAllEnvs();
          vi.stubEnv("ORDER_BASE_URL", BASE);
        }
        rowsChecked.push(c.row.split(" ")[0]!);
      }
      expect(rowsChecked).toEqual(["G1", "G2", "G3", "G4", "G5", "G5b", "G6", "G6w", "G7", "G7b", "C1", "C2", "C3", "C4", "C4b", "C4c", "C5", "C6", "C7", "C8", "C9", "C10", "R1", "R2", "R3", "R4"]);
    }, 90_000);
  });

  describe("the receipt page", () => {
    it("shows only the receipt, behind the token and the merchant's own address", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const id = await counterOrder();
      await call("POST", `orders/${id}/receipt`, { phone: "081234567896" });
      const [row] = await rows(id);
      const receipt = await getReceipt(db, "nostro-cafe", row.token);
      expect(receipt).toMatchObject({ phoneMasked: "+62 812-****-7896", order: { id, grandTotal: 40_000, paymentStatus: "paid" } });
      if (receipt?.kind !== "order") throw new Error("expected an order");
      expect(receipt.order.items).toEqual([expect.objectContaining({ name: "Kopi Struk", qty: 2, lineTotal: 40_000 })]);
      // Nothing about the cashier or the member: no staff name, no points, no full number.
      expect(JSON.stringify(receipt)).not.toMatch(/Budi|6281234567896|points|poin/i);
      expect(await getReceipt(db, "another-merchant", row.token)).toBeNull();
      expect(await getReceipt(db, "nostro-cafe", `${row.token.slice(0, -1)}${row.token.endsWith("x") ? "y" : "x"}`)).toBeNull();
      expect(await getReceipt(db, "nostro-cafe", "short")).toBeNull();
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
      expect(snap!.receipts).toEqual([{ phone: "+6281234567897", link: await short(id) }]);
      await applyOrderSnapshot(crmDb(db), snap!, NOON, { rewardOnSale: ALWAYS_ON_SALE });
      await applyOrderSnapshot(crmDb(db), snap!, NOON, { rewardOnSale: ALWAYS_ON_SALE });
      expect(await receipts(id)).toEqual([expect.objectContaining({ purpose: "transactional", to_address: "+6281234567897", body: expect.stringContaining(`${await short(id)} ya.`) })]);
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
      expect((await buildOrderSnapshot(db, id, undefined, { now: NOON }))!.receipts).toEqual([{ phone: "+6281234567898", link: await short(id) }]);
      expect((await snapshot(id, false))!.receipts).toEqual([]);
      // The win-campaign path skips the receipt lookups altogether (review of #592).
      expect((await buildOrderSnapshot(db, id, undefined, { now: NOON, receipts: false }))!.receipts).toEqual([]);
    });

    it("still sends the struk, with the full link, when its short link cannot be made inside the relay's transaction (Hermes m2, QA T1 on #694)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      const web = await webOrder("081234567870");
      await pay(web);
      const counter = await counterOrder();
      failed.length = 0;
      // The table is out of reach, as QA did it: every short link fails with a real SQL error in the
      // relay's own transaction (the tick) and in the cashier's command (its savepoint).
      await sql`ALTER TABLE short_links RENAME TO short_links_away`.execute(db);
      let answer: unknown;
      try {
        expect(await relayOrderEvents(db, NOON)).toMatchObject({ failed: 0 });
        answer = await call("POST", `orders/${counter}/receipt`, { phone: "081234567871" });
      } finally {
        await sql`ALTER TABLE short_links_away RENAME TO short_links`.execute(db);
      }
      expect(answer).toMatchObject({ receipt: "queued" });
      const [row] = await rows(counter);
      expect(await receipts(web)).toEqual([expect.objectContaining({ status: "queued", body: expect.stringContaining(`${BASE}/order/nostro-cafe/status/${web} ya.`) })]);
      expect(await receipts(counter)).toEqual([expect.objectContaining({ status: "queued", body: expect.stringContaining(`${BASE}/order/nostro-cafe/struk/${row!.token} ya.`) })]);
      expect(failed).toEqual(
        expect.arrayContaining([
          [expect.anything(), expect.objectContaining({ service: "crm", tags: expect.objectContaining({ step: "short_link", order_id: web }) })],
          [expect.anything(), expect.objectContaining({ service: "crm", tags: expect.objectContaining({ step: "short_link", order_id: counter }) })],
        ]),
      );
      // Back in reach, the next struk goes with its short link again.
      const later = await webOrder("081234567872");
      await pay(later);
      await relayOrderEvents(db, NOON);
      expect(await receipts(later)).toEqual([expect.objectContaining({ status: "queued", body: expect.stringContaining(`${await short(later)} ya.`) })]);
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

    describe("a table bill's struk (#598)", () => {
      /** A bill of guest orders at the table, oldest first, each with the number its guest gave (or none). */
      const bill = async (phones: (string | null)[]) => {
        const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).executeTakeFirstOrThrow();
        const open = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, status: "open", opened_via: "qr" }).returning("id").executeTakeFirstOrThrow();
        const ids: string[] = [];
        for (const [index, phone] of phones.entries()) {
          const id = await webOrder(phone);
          await db
            .updateTable("orders")
            .set({ source: "qr_table", table_id: table.id, table_session_id: open.id, payment_status: "on_bill", placed_at: new Date(NOON.getTime() - (phones.length - index) * 600_000) })
            .where("id", "=", id)
            .execute();
          ids.push(id);
        }
        await recomputeTableSession(db, open.id);
        return { session: open.id, ids };
      };
      /** What the cashier does: take the whole bill in cash (or part of it), through the real command. */
      const payBill = (session: string, amount: number) => call("POST", "payments", { id: randomUUID(), tableSessionId: session, method: "cash_at_counter", amount, tendered: amount });
      /** The bill paid in full without the till: every order paid, the bill settled. */
      const settleDirect = async (session: string, ids: string[]) => {
        for (const id of ids) await pay(id);
        await db.updateTable("table_sessions").set({ status: "paid" }).where("id", "=", session).execute();
      };
      const due = (ids: string[]) => Promise.all(ids.map(async (id) => ((await buildOrderSnapshot(db, id, undefined, { webReceipts: true, now: NOON }))?.receipts ?? []).map(({ phone, link }) => ({ phone, link }))));
      afterEach(async () => {
        await db.updateTable("table_sessions").set({ status: "closed", closed_at: NOON }).where("status", "in", ["open", "bill_requested"]).execute();
      });

      it("sends one struk once the bill is paid in full, to the first order that left a number, and links the bill's page", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        // The first order left no number; the second did, the third did too.
        const { session, ids } = await bill([null, "081234567802", "081234567804"]);
        const [first, second, third] = ids as [string, string, string];

        // Open, asked for, and part paid: no struk. A part payment is not enough.
        expect(await due(ids)).toEqual([[], [], []]);
        await db.updateTable("table_sessions").set({ status: "bill_requested" }).where("id", "=", session).execute();
        expect(await due(ids)).toEqual([[], [], []]);
        await payBill(session, 40_000);
        expect(await due(ids)).toEqual([[], [], []]);
        await relayOrderEvents(db, NOON);
        for (const id of ids) expect(await receipts(id)).toEqual([]);

        // Paid in full at the counter: one struk, on the second order, not one per order.
        await payBill(session, 80_000);
        const afterPay = await due(ids);
        const [row] = await rows(second);
        expect(row!.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
        expect(afterPay).toEqual([[], [{ phone: "+6281234567802", link: await short(second, row!.token) }], []]);
        await relayOrderEvents(db, NOON);
        expect(await receipts(second)).toEqual([expect.objectContaining({ channel: "whatsapp", purpose: "transactional", status: "queued", to_address: "+6281234567802", body: expect.stringContaining(await short(second, row!.token)) })]);
        // The text names the bill and its total, not the carrier order's number and Rp40.000 (QA M1 on #634).
        const orderNo = (await db.selectFrom("orders").select("order_no").where("id", "=", second).executeTakeFirstOrThrow()).order_no;
        const text = (await receipts(second))[0].body as string;
        // The whole default sentence reads well, with no doubled noun.
        expect(text).toMatch(/^Makasih sudah mampir ke .+! Struk pesanan Meja \S+, 3 kali pesan \(Rp120\.000\) bisa dilihat di http\S+ ya\.$/);
        expect(text).toContain("Rp120.000");
        expect(text).not.toContain("Rp40.000");
        expect(text).not.toContain(orderNo);
        for (const id of [first, third]) {
          expect(await receipts(id)).toEqual([]);
          expect(await rows(id)).toEqual([]);
        }

        // Again, and after the bill is closed: still the one struk, the same token.
        await relayOrderEvents(db, NOON);
        await db.updateTable("table_sessions").set({ status: "closed", closed_at: NOON }).where("id", "=", session).execute();
        expect(await due(ids)).toEqual([[], [{ phone: "+6281234567802", link: await short(second, row!.token) }], []]);
        await relayOrderEvents(db, NOON);
        expect(await receipts(second)).toHaveLength(1);
        expect((await rows(second)).map((r) => r.token)).toEqual([row!.token]);
      });

      it("opens a page with every order on the bill, the bill's total, what was paid and how, and nothing personal", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const { session, ids } = await bill(["081234567811", null, "081234567812"]);
        await payBill(session, 100_000);
        await payBill(session, 20_000);
        await due(ids);
        const [row] = await rows(ids[0]!);
        const receipt = await getReceipt(db, "nostro-cafe", row!.token);
        expect(receipt).toMatchObject({
          kind: "bill",
          tableCode: expect.any(String),
          phoneMasked: "+62 812-****-7811",
          // Two payments taken in the same instant have no fixed order.
          payments: expect.arrayContaining([
            { method: "Tunai", amount: 100_000 },
            { method: "Tunai", amount: 20_000 },
          ]),
          bill: { grandTotal: 120_000, paidTotal: 120_000, outstanding: 0, subtotal: 120_000 },
        });
        if (receipt?.kind !== "bill") throw new Error("expected a bill");
        expect(receipt.bill.rounds).toHaveLength(3);
        expect(receipt.bill.rounds.map((round) => round.label)).toEqual(await Promise.all(ids.map(async (id) => (await db.selectFrom("orders").select("order_no").where("id", "=", id).executeTakeFirstOrThrow()).order_no)));
        expect(receipt.bill.rounds.every((round) => round.items[0]?.name === "Kopi Struk" && round.items[0].lineTotal === 40_000)).toBe(true);
        expect(receipt.paidAt).not.toBeNull();
        // The other guests' numbers, the staff and the points never reach the page.
        expect(JSON.stringify(receipt)).not.toMatch(/6281234567811|6281234567812|Budi|points|poin/i);
        // Behind the merchant's own address and the exact token, like an order's.
        expect(await getReceipt(db, "another-merchant", row!.token)).toBeNull();
        expect(await getReceipt(db, "nostro-cafe", `${row!.token.slice(0, -1)}${row!.token.endsWith("x") ? "y" : "x"}`)).toBeNull();
        // A bill that is not paid in full has no page, whatever a token says.
        await db.updateTable("table_sessions").set({ status: "bill_requested" }).where("id", "=", session).execute();
        expect(await getReceipt(db, "nostro-cafe", row!.token)).toBeNull();
      });

      it("skips an order that cannot carry the struk: a cashier's number, a test order, one that did not go ahead or was refunded", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const { session, ids: live } = await bill(["081234567821", "081234567823", "081234567824", "081234567825"]);
        // A test order from Studio's "Coba", the oldest of all, on the same bill.
        const pass = await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON);
        const test = await webOrder("081234567822", { testToken: pass.token });
        await db
          .updateTable("orders")
          .set({ source: "qr_table", table_session_id: session, payment_status: "on_bill", customer_phone: "+6281234567822", placed_at: new Date(NOON.getTime() - 3_000_000) })
          .where("id", "=", test)
          .execute();
        const ids = [...live, test];
        const [cashier, cancelled, refunded, guest] = live as [string, string, string, string];
        await db.updateTable("orders").set({ customer_phone_origin: "cashier" }).where("id", "=", cashier).execute();
        await db.updateTable("orders").set({ status: "cancelled" }).where("id", "=", cancelled).execute();
        await settleDirect(session, ids);
        await db.updateTable("orders").set({ payment_status: "refunded" }).where("id", "=", refunded).execute();
        expect(await due(ids)).toEqual([[], [], [], [{ phone: "+6281234567825", link: expect.stringMatching(/^https:\/\/order\.example\.com\/order\/nostro-cafe\/s\/[A-Za-z0-9]{12}$/) }], []]);
        expect((await rows(guest)).map((r) => r.phone)).toEqual(["+6281234567825"]);
        for (const id of [cashier, test, cancelled, refunded]) expect(await rows(id)).toEqual([]);
      });

      it("sends nothing when no guest left a number, when the store does not send by WhatsApp, or when the bill is not settled", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const none = await bill([null, null]);
        await settleDirect(none.session, none.ids);
        expect(await due(none.ids)).toEqual([[], []]);
        await db.updateTable("table_sessions").set({ status: "closed", closed_at: NOON }).where("id", "=", none.session).execute();

        const some = await bill(["081234567831"]);
        // Orders paid one by one while the bill is still open: the bill is not settled.
        for (const id of some.ids) await pay(id);
        expect(await due(some.ids)).toEqual([[]]);
        await db.updateTable("table_sessions").set({ status: "paid" }).where("id", "=", some.session).execute();
        await db.insertInto("store_settings").values({ store_id: STORE, receipt_channel: "none" }).onConflict((oc) => oc.column("store_id").doUpdateSet({ receipt_channel: "none" })).execute();
        expect(await due(some.ids)).toEqual([[]]);
        expect(await rows(some.ids[0]!)).toEqual([]);
        await db.updateTable("store_settings").set({ receipt_channel: null }).where("store_id", "=", STORE).execute();
        // Back to the default: the same bill now gets its struk, so the nothing above was the setting.
        expect(await due(some.ids)).toEqual([[{ phone: "+6281234567831", link: expect.stringContaining("/order/nostro-cafe/s/") }]]);
      });

      it("is not sent from the cashier's tap, which still answers table_bill and keeps the number", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const { session, ids } = await bill(["081234567841", "081234567842"]);
        await settleDirect(session, ids);
        expect(await call("POST", `orders/${ids[1]}/receipt`, { phone: "081234567843" })).toMatchObject({ receipt: "table_bill" });
        expect((await db.selectFrom("orders").select("customer_phone").where("id", "=", ids[1]!).executeTakeFirstOrThrow()).customer_phone).toBe("+6281234567843");
        expect(await rows(ids[1]!)).toEqual([]);
        expect(await receipts(ids[1]!)).toEqual([]);
        // The bill's own struk is the first order's, as before the tap.
        expect(await due(ids)).toEqual([[{ phone: "+6281234567841", link: expect.stringContaining("/order/nostro-cafe/s/") }], []]);
      });

      it("belongs to the session: a carrier cancelled and refunded after the bill was paid does not hand the struk to another guest", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const { session, ids } = await bill(["081234567851", "081234567852"]);
        await payBill(session, 80_000);
        await due(ids);
        await relayOrderEvents(db, NOON);
        expect(await receipts(ids[0]!)).toHaveLength(1);
        await db.updateTable("orders").set({ status: "cancelled", payment_status: "refunded" }).where("id", "=", ids[0]!).execute();
        await relayOrderEvents(db, NOON);
        await sweepBillReceipts(db, NOON);
        expect((await due(ids))[1]).toEqual([]);
        expect(await rows(ids[1]!)).toEqual([]);
        expect(await receipts(ids[1]!)).toEqual([]);
        expect(await receipts(ids[0]!)).toHaveLength(1);
      });

      it("skips a number the receipt table would refuse and lets the next guest carry the struk", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const { session, ids } = await bill(["081234567861", "081234567862"]);
        await db.updateTable("orders").set({ customer_phone: "0812" }).where("id", "=", ids[0]!).execute();
        await settleDirect(session, ids);
        expect(await due(ids)).toEqual([[], [{ phone: "+6281234567862", link: expect.stringContaining("/order/nostro-cafe/s/") }]]);
      });

      it("reaches a bill paid while WhatsApp was off, once it is on, once, and not after a day", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        vi.stubEnv("CRM_MESSAGE_SENDER", "off");
        const { session, ids } = await bill(["081234567871", "081234567872"]);
        await settleDirect(session, ids);
        expect(await sweepBillReceipts(db, NOON)).toBe(0);
        expect(await rows(ids[0]!)).toEqual([]);
        vi.unstubAllEnvs();
        vi.stubEnv("ORDER_BASE_URL", BASE);
        // A day and an hour later: too late, as for a web order.
        expect(await sweepBillReceipts(db, new Date(NOON.getTime() + 25 * 3600_000))).toBe(0);
        expect(await rows(ids[0]!)).toEqual([]);
        expect(await sweepBillReceipts(db, NOON)).toBeGreaterThanOrEqual(1);
        expect((await rows(ids[0]!)).map((r) => r.phone)).toEqual(["+6281234567871"]);
        expect(await receipts(ids[0]!)).toHaveLength(1);
        // Again: nothing new.
        await sweepBillReceipts(db, NOON);
        await relayOrderEvents(db, NOON);
        expect(await rows(ids[0]!)).toHaveLength(1);
        expect(await receipts(ids[0]!)).toHaveLength(1);
        expect(await receipts(ids[1]!)).toEqual([]);
      });

      it("opens no page for a test order's bill, counts only what payments keep after a refund, and keeps a payment whose method was removed", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const { session, ids } = await bill(["081234567881"]);
        await payBill(session, 30_000);
        await payBill(session, 10_000);
        await due(ids);
        const [row] = await rows(ids[0]!);
        const payments = await db.selectFrom("payments").select(["id", "amount", "merchant_payment_method_id"]).where("table_session_id", "=", session).orderBy("created_at").execute();
        // 10,000 of the first payment went back; the second was refunded in full.
        await db.insertInto("refunds").values({ payment_id: payments[0]!.id, table_session_id: session, amount: 10_000, reason: "test", status: "succeeded" }).execute();
        await db.insertInto("refunds").values({ payment_id: payments[1]!.id, table_session_id: session, amount: 10_000, reason: "test", status: "succeeded" }).execute();
        const partly = await getReceipt(db, "nostro-cafe", row!.token);
        if (partly?.kind !== "bill") throw new Error("expected a bill");
        expect(partly.payments).toEqual([{ method: "Tunai", amount: 20_000 }]);
        // A payment taken on one of the bill's orders shows too.
        await db.insertInto("payments").values({ id: randomUUID(), order_id: ids[0]!, merchant_payment_method_id: payments[0]!.merchant_payment_method_id, amount: 5_000, status: "paid", idempotency_key: `t:${randomUUID()}`, paid_at: NOON }).execute();
        const withOrder = await getReceipt(db, "nostro-cafe", row!.token);
        if (withOrder?.kind !== "bill") throw new Error("expected a bill");
        expect(withOrder.payments.map((p) => p.amount).sort((a, b) => b - a)).toEqual([20_000, 5_000]);
        // A payment whose method is not this merchant's any more keeps its row, under a plain label.
        const stray = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "<>", MERCHANT).limit(1).executeTakeFirst();
        if (stray) {
          await db.updateTable("payments").set({ merchant_payment_method_id: stray.id }).where("id", "=", payments[0]!.id).execute();
          const orphan = await getReceipt(db, "nostro-cafe", row!.token);
          if (orphan?.kind !== "bill") throw new Error("expected a bill");
          expect(orphan.payments.find((p) => p.amount === 20_000)).toEqual({ method: "Pembayaran", amount: 20_000 });
        }
      });

      it("is not held back by 200 paid bills nobody left a number on", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        for (let i = 0; i < 201; i++) {
          const none = await bill([null]);
          await settleDirect(none.session, none.ids);
        }
        const some = await bill(["081234567899"]);
        await settleDirect(some.session, some.ids);
        expect(await sweepBillReceipts(db, NOON)).toBe(1);
        expect((await rows(some.ids[0]!)).map((r) => r.phone)).toEqual(["+6281234567899"]);
      }, 180_000);

      it("leaves a store that does not send by WhatsApp out of the sweep, and takes the oldest payments first", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const old = await bill(["081234567801"]);
        await settleDirect(old.session, old.ids);
        await db.updateTable("orders").set({ paid_at: new Date(NOON.getTime() - 3_600_000) }).where("id", "in", old.ids).execute();
        const fresh = await bill(["081234567802"]);
        await settleDirect(fresh.session, fresh.ids);
        await db.insertInto("store_settings").values({ store_id: STORE, receipt_channel: "none" }).onConflict((oc) => oc.column("store_id").doUpdateSet({ receipt_channel: "none" })).execute();
        expect(await sweepBillReceipts(db, NOON)).toBe(0);
        await db.updateTable("store_settings").set({ receipt_channel: null }).where("store_id", "=", STORE).execute();
        // With room for one bill only, the one paid longest ago is reached first: it is nearest the end of its day.
        expect(await sweepBillReceipts(db, NOON, process.env, 1)).toBe(1);
        expect((await rows(old.ids[0]!)).map((r) => r.phone)).toEqual(["+6281234567801"]);
        expect(await rows(fresh.ids[0]!)).toEqual([]);
        expect(await sweepBillReceipts(db, NOON)).toBeGreaterThanOrEqual(1);
        expect((await rows(fresh.ids[0]!)).map((r) => r.phone)).toEqual(["+6281234567802"]);
      });

      it("opens no page for the bill of a test order", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const { session, ids } = await bill(["081234567891"]);
        const pass = await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, NOON);
        const test = await webOrder("081234567892", { testToken: pass.token });
        await db.updateTable("orders").set({ source: "qr_table", table_session_id: session, payment_status: "on_bill", customer_phone: "+6281234567892" }).where("id", "=", test).execute();
        await settleDirect(session, [...ids, test]);
        await due(ids);
        const [real] = await rows(ids[0]!);
        await db.insertInto("order_receipts").values({ merchant_id: MERCHANT, store_id: STORE, order_id: test, token: "t".repeat(32), phone: "+6281234567892" }).execute();
        expect(await getReceipt(db, "nostro-cafe", "t".repeat(32))).toBeNull();
        expect(await getReceipt(db, "nostro-cafe", real!.token)).toMatchObject({ kind: "bill" });
      });

      it("leaves an order on its own with its status-page struk", async () => {
        vi.stubEnv("ORDER_BASE_URL", BASE);
        const alone = await webOrder("081234567803");
        await pay(alone);
        expect((await buildOrderSnapshot(db, alone, undefined, { webReceipts: true, now: NOON }))!.receipts).toEqual([{ phone: "+6281234567803", link: await short(alone) }]);
      });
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
      expect((await receipts(id))[0].body).toMatch(/^Terima kasih atas pesanan Anda di Nostro Cafe Tebet\. Struk pesanan .+ sebesar Rp40\.000 dapat dilihat di https:\/\/order\.example\.com\/order\/nostro-cafe\/s\/[A-Za-z0-9]{12}\. Terima kasih\.$/);
    });
  });
});

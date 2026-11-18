import { receiptDetailError } from "@/lib/crm/receipt-detail";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));
const warned = vi.hoisted(() => [] as unknown[][]);
const failed = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/server/telemetry/posthog", async (original) => ({
  ...(await original<typeof import("@/server/telemetry/posthog")>()),
  captureServerMessage: (...args: unknown[]) => void warned.push(args),
  captureServerError: (...args: unknown[]) => void failed.push(args),
}));

const { parseGuestOrderInput, placeGuestOrder } = await import("@/server/order/place");
const { recomputeTableSession } = await import("@/server/order/test-orders");
const { registerCounterDevice } = await import("./counter-device");
const { handleCounterRequest } = await import("@/server/counter/http");
const { hashPassword } = await import("@/server/auth/password");
const { crmDb } = await import("@/server/crm/db");
const { orderEmailReceipt } = await import("@/server/receipts/email-detail");
const { applyOrderToCrm, relayOrderEvents } = await import("@/server/crm-bridge");

/*
 * (Harness copied from wa-receipts-flow.) WhatsApp receipts (#402): the cashier's "Kirim struk ke WA" on the Lunas screen, the token page it
 * links to, and the web or QR order's receipt once it is paid (decision B of #595). The
 * development fake sender stands in for OpenWA; nothing is sent, only queued.
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const NOON = new Date("2026-11-05T10:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const PASSWORD = "kasir-uji-2026";
const BASE = "https://order.example.com";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

describe.skipIf(!testDatabaseUrl)("The struk by email (plan 2026-11-04-struk-email-asli)", () => {
  const clock = NOON;
  let db: Kysely<DB>;
  let kopi = "";
  let deviceToken = "";
  let session = "";

  const request = async (method: string, route: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (session) headers.authorization = `Bearer ${session}`;
    if (method !== "GET") headers["idempotency-key"] = randomUUID();
    const req = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, req, route.split("?")[0].split("/"), { now: clock, orderBaseUrl: null });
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
  const counterOrderUnpaid = async () => {
    const id = randomUUID();
    await call("POST", "orders", { id, channel: "takeaway", printKitchen: false, items: [{ id: randomUUID(), dishId: kopi, qty: 2 }] });
    await call("POST", `orders/${id}/receipt`, { phone: nextPhone() }).catch(() => undefined);
    return id;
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
    deviceToken = registered.deviceToken;
    session = (await call("POST", "auth/login", { email: "budi@struk.test", password: PASSWORD })).sessionToken;
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await db?.destroy();
  });


  const emails = (extra?: (q: ReturnType<typeof baseQuery>) => ReturnType<typeof baseQuery>) => (extra ?? ((q) => q))(baseQuery()).orderBy("created_at").execute();
  function baseQuery() {
    return db.selectFrom("crm_messages").select(["channel", "purpose", "status", "to_address", "subject", "body", "dedupe_key", "receipt", "send_after", "created_at"]).where("merchant_id", "=", MERCHANT).where("channel", "=", "email");
  }
  /** The CRM member the number made, with an email identity the guest confirmed (or not). */
  const addEmail = async (phone: string, address: string, verified: boolean) => {
    const identity = await db.selectFrom("crm_identities").select("customer_id").where("merchant_id", "=", MERCHANT).where("value", "=", phone).executeTakeFirstOrThrow();
    await db.insertInto("crm_identities").values({ merchant_id: MERCHANT, customer_id: identity.customer_id, kind: "email", value: address, verified_at: verified ? NOON : null }).execute();
    return identity.customer_id;
  };
  /** A counter order whose struk was asked for on this number; applied to CRM with no email known yet. */
  const asked = async (phone: string) => {
    const id = await counterOrder();
    await call("POST", `orders/${id}/receipt`, { phone });
    await relayOrderEvents(db, clock);
    return id;
  };
  const reapply = (id: string) => db.transaction().execute((trx) => applyOrderToCrm(trx, id, clock));
  /** The platform's struk-email switch is a Servana Admin setting (#1541), not an environment variable. */
  const platformSwitch = (on: boolean) =>
    db
      .insertInto("platform_settings")
      .values({ key: "email_receipts_enabled", value: on ? 1 : 0 })
      .onConflict((oc) => oc.column("key").doUpdateSet({ value: on ? 1 : 0 }))
      .execute();
  let phoneSeq = 0;
  function nextPhone() {
    return `+62812345${String(60000 + ++phoneSeq)}`;
  }

  const guestOrder = async () => {
    const phone = nextPhone();
    const id = await asked(phone);
    return { id, phone };
  };

  describe("the rules", () => {
    it("sends nothing while the switch is off, which is the default", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await platformSwitch(false);
      const { id, phone } = await guestOrder();
      await addEmail(phone, "satu@contoh.test", true);
      await reapply(id);
      expect(await emails((q) => q.where("dedupe_key", "like", `receipt-email:${id}`))).toEqual([]);
    });

    it("sends nothing for a merchant that turned the struk email off, even with the platform switch on", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await platformSwitch(true);
      const { id, phone } = await guestOrder();
      await addEmail(phone, "dua@contoh.test", true);
      await db.updateTable("merchant_settings").set({ email_receipts_enabled: false }).where("merchant_id", "=", MERCHANT).execute();
      try {
        await reapply(id);
      } finally {
        await db.updateTable("merchant_settings").set({ email_receipts_enabled: true }).where("merchant_id", "=", MERCHANT).execute();
      }
      expect(await emails((q) => q.where("dedupe_key", "like", `receipt-email:${id}`))).toEqual([]);
    });

    it("is on for a merchant by default, so the platform switch alone decides (the behaviour from before the merchant switch)", async () => {
      const row = await db.selectFrom("merchant_settings").select("email_receipts_enabled").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow();
      expect(row.email_receipts_enabled).toBe(true);
    });

    it("queues one transactional email behind the WhatsApp struk, to the confirmed address, with the order's detail and the same link", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await platformSwitch(true);
      const { id, phone } = await guestOrder();
      await addEmail(phone, "tiga@contoh.test", true);
      await reapply(id);
      await reapply(id);
      const [mail, ...rest] = await emails((q) => q.where("dedupe_key", "=", `receipt-email:${id}`));
      expect(rest).toEqual([]);
      expect(mail).toMatchObject({ channel: "email", purpose: "transactional", status: "queued", to_address: "tiga@contoh.test" });
      const wa = await db.selectFrom("crm_messages").select(["body", "send_after"]).where("dedupe_key", "=", `receipt:${id}:${phone}`).executeTakeFirstOrThrow();
      const link = /(https:\/\/\S+)/.exec(wa.body!)![1];
      const order = await db.selectFrom("orders").select("order_no").where("id", "=", id).executeTakeFirstOrThrow();
      expect(mail.receipt).toMatchObject({ orderNo: order.order_no, branch: "Nostro Cafe Tebet", lines: [{ name: "Kopi Struk", qty: 2, lineTotal: 40_000, depth: 0 }], subtotal: 40_000, discount: 0, total: 40_000, link });
      expect(mail.subject).toBe(`Struk pesanan ${order.order_no} di Nostro Cafe Tebet`);
      expect(mail.body).not.toMatch(/promo|diskon spesial|\{\{/i);
      // Behind the WhatsApp struk (which goes at once), never ahead of it.
      expect(mail.send_after.getTime()).toBeGreaterThanOrEqual(wa.send_after.getTime() + 2 * 60_000);
    });

    it("sends nothing to an address the guest has not confirmed, or to a test customer", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await platformSwitch(true);
      const a = await guestOrder();
      await addEmail(a.phone, "belum@contoh.test", false);
      await reapply(a.id);
      expect(await emails((q) => q.where("dedupe_key", "=", `receipt-email:${a.id}`))).toEqual([]);

      const b = await guestOrder();
      const customerId = await addEmail(b.phone, "uji@contoh.test", true);
      // is_test is fixed at insert by a trigger; the test flips it with the triggers off.
      await sql`ALTER TABLE crm_customers DISABLE TRIGGER USER`.execute(db);
      await db.updateTable("crm_customers").set({ is_test: true }).where("id", "=", customerId).execute();
      await sql`ALTER TABLE crm_customers ENABLE TRIGGER USER`.execute(db);
      await reapply(b.id);
      expect(await emails((q) => q.where("dedupe_key", "=", `receipt-email:${b.id}`))).toEqual([]);
    });

    it("sends nothing when no WhatsApp struk is due (an order not yet paid)", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await platformSwitch(true);
      const unpaid = await counterOrderUnpaid();
      await reapply(unpaid);
      expect(await emails((q) => q.where("dedupe_key", "=", `receipt-email:${unpaid}`))).toEqual([]);
    });
  });

  describe("the detail", () => {
    it("lists a paid option under its dish, and the lines add up to the subtotal: a dish's own line_total does not hold its options (place.ts adds them for the guest page)", async () => {
      const id = await counterOrder();
      const dish = await db.selectFrom("order_items").select(["id", "dish_id"]).where("order_id", "=", id).where("depth", "=", 0).executeTakeFirstOrThrow();
      const extra = await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Extra Almond Slice", base_price: 5_000 }).returning("id").executeTakeFirstOrThrow();
      const group = await db.insertInto("customization_groups").values({ merchant_id: MERCHANT, parent_dish_id: kopi, name: "Tambahan" }).returning("id").executeTakeFirstOrThrow();
      const option = await db.insertInto("customization_options").values({ merchant_id: MERCHANT, group_id: group.id, child_dish_id: extra.id, price_delta: 5_000 }).returning("id").executeTakeFirstOrThrow();
      await db.insertInto("order_items").values({ order_id: id, dish_id: dish.dish_id, parent_order_item_id: dish.id, customization_option_id: option.id, depth: 1, name_snapshot: "Extra Almond Slice", qty: 1, unit_price: 5_000, line_total: 5_000, sort_order: 99 }).execute();
      const order = await db.selectFrom("orders").select(["order_no", "channel", "table_id"]).where("id", "=", id).executeTakeFirstOrThrow();
      const detail = await orderEmailReceipt(db, { id, orderNo: order.order_no, channel: order.channel, tableId: order.table_id, subtotal: 45_000, discountTotal: 0, grandTotal: 45_000, roundingAmount: 0 }, { branch: "Nostro Cafe", link: "https://x.example/s/1" });
      expect(detail.lines).toEqual([
        { name: "Kopi Struk", qty: 2, lineTotal: 40_000, depth: 0 },
        { name: "Extra Almond Slice", qty: 1, lineTotal: 5_000, depth: 1 },
      ]);
      expect(detail.lines.reduce((sum, l) => sum + l.lineTotal, 0)).toBe(detail.subtotal);
      // How it was ordered and paid: only what the order says.
      expect(detail).toMatchObject({ orderMode: "Ambil sendiri", payment: "Bayar di kasir" });
    });

    it("leaves the two small lines out when the order does not say how it was paid", async () => {
      const id = randomUUID();
      await call("POST", "orders", { id, channel: "takeaway", printKitchen: false, items: [{ id: randomUUID(), dishId: kopi, qty: 1 }] });
      const order = await db.selectFrom("orders").select(["order_no", "channel", "table_id"]).where("id", "=", id).executeTakeFirstOrThrow();
      const detail = await orderEmailReceipt(db, { id, orderNo: order.order_no, channel: order.channel, tableId: order.table_id, subtotal: 20_000, discountTotal: 0, grandTotal: 20_000, roundingAmount: 0 }, { branch: "Nostro Cafe", link: "https://x.example/s/1" });
      expect(detail.payment).toBeUndefined();
    });
  });

  describe("a table bill", () => {
    it("is one email with every order of the bill, and the bill's total", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await platformSwitch(true);
      const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).executeTakeFirstOrThrow();
      const open = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, status: "open", opened_via: "qr" }).returning("id").executeTakeFirstOrThrow();
      const ids: string[] = [];
      const phones = ["081234569901", null, "081234569902"];
      for (const [index, phone] of phones.entries()) {
        const id = await webOrder(phone);
        await db.updateTable("orders").set({ source: "qr_table", table_id: table.id, table_session_id: open.id, payment_status: "on_bill", placed_at: new Date(NOON.getTime() - (phones.length - index) * 600_000) }).where("id", "=", id).execute();
        ids.push(id);
      }
      await recomputeTableSession(db, open.id);
      await call("POST", "payments", { id: randomUUID(), tableSessionId: open.id, method: "cash_at_counter", amount: 120_000, tendered: 120_000 });
      await relayOrderEvents(db, clock);
      await addEmail("+6281234569901", "bill@contoh.test", true);
      await addEmail("+6281234569902", "bill2@contoh.test", true);
      for (const id of ids) await reapply(id);
      const mails = await emails((q) => q.where("dedupe_key", "=", `receipt-email:bill:${open.id}`));
      expect(mails).toHaveLength(1);
      const detail = mails[0].receipt as Loose;
      expect(detail.lines.filter((l: Loose) => l.heading).map((l: Loose) => l.name)).toHaveLength(3);
      expect(detail.lines.filter((l: Loose) => !l.heading)).toHaveLength(3);
      expect(detail.total).toBe(120_000);
      // The item lines add up to the bill's subtotal, so a struk whose lines drift from it is caught.
      expect(detail.lines.filter((l: Loose) => !l.heading && l.depth === 0).reduce((n: number, l: Loose) => n + l.lineTotal, 0)).toBe(detail.subtotal);
      expect(detail.orderNo).toMatch(/^Meja \S+, 3 kali pesan$/);
      // The one carrier is the first order that left a number; the other number gets no email of its own.
      expect(mails[0].to_address).toBe("bill@contoh.test");
    });

    it("carries the bill's service charge as one summed line, so the lines add up to the total, and keeps an expired order, which the bill's total still counts", async () => {
      vi.stubEnv("ORDER_BASE_URL", BASE);
      await platformSwitch(true);
      const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).executeTakeFirstOrThrow();
      const open = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id, status: "open", opened_via: "qr" }).returning("id").executeTakeFirstOrThrow();
      const ids: string[] = [];
      const phones = ["081234569911", null, "081234569912"];
      for (const [index, phone] of phones.entries()) {
        const id = await webOrder(phone);
        await db.updateTable("orders").set({ source: "qr_table", table_id: table.id, table_session_id: open.id, payment_status: "on_bill", placed_at: new Date(NOON.getTime() - (phones.length - index) * 600_000) }).where("id", "=", id).execute();
        ids.push(id);
      }
      // The first two orders carry a 10% service charge; the third is expired: the bill's own total (and the WhatsApp label) still count it, so the email must too.
      const sub = async (id: string) => Number((await db.selectFrom("orders").select("subtotal").where("id", "=", id).executeTakeFirstOrThrow()).subtotal);
      for (const id of ids.slice(0, 2)) {
        const fee = (await sub(id)) / 10;
        await db.insertInto("order_charges").values({ order_id: id, code: "service", name: "Service", type: "percent", base: "subtotal", base_amount: await sub(id), rate: "10", rounding: "round", amount: fee, sequence: 1 }).execute();
        await db.updateTable("orders").set({ charge_total: fee, grand_total: (await sub(id)) + fee }).where("id", "=", id).execute();
      }
      await db.updateTable("orders").set({ status: "expired" }).where("id", "=", ids[2]).execute();
      // The first order is rounded by 5 rupiah: its grand_total carries it, so the bill's total does too.
      const first = await db.selectFrom("orders").select("grand_total").where("id", "=", ids[0]).executeTakeFirstOrThrow();
      await db.updateTable("orders").set({ rounding_amount: 5, grand_total: Number(first.grand_total) + 5 }).where("id", "=", ids[0]).execute();
      await recomputeTableSession(db, open.id);
      const bill = await db.selectFrom("table_sessions").select(["subtotal", "grand_total"]).where("id", "=", open.id).executeTakeFirstOrThrow();
      const fees = (Number(bill.subtotal) * 2) / 3 / 10;
      expect(Number(bill.grand_total)).toBe(Number(bill.subtotal) + fees + 5);
      await call("POST", "payments", { id: randomUUID(), tableSessionId: open.id, method: "cash_at_counter", amount: Number(bill.grand_total), tendered: Number(bill.grand_total) });
      await relayOrderEvents(db, clock);
      await addEmail("+6281234569911", "bill3@contoh.test", true);
      for (const id of ids) await reapply(id);
      const mails = await emails((q) => q.where("dedupe_key", "=", `receipt-email:bill:${open.id}`));
      expect(mails).toHaveLength(1);
      const detail = mails[0].receipt as Loose;
      expect(detail.lines.filter((l: Loose) => l.heading)).toHaveLength(3);
      expect(detail.fees).toEqual([{ label: "Service", amount: fees }, { label: "Pembulatan", amount: 5 }]);
      const lineSum = detail.lines.filter((l: Loose) => !l.heading && l.depth === 0).reduce((n: number, l: Loose) => n + l.lineTotal, 0);
      expect(lineSum).toBe(Number(bill.subtotal));
      expect(detail.subtotal - detail.discount + detail.fees.reduce((n: number, f: Loose) => n + f.amount, 0)).toBe(detail.total);
      expect(detail.total).toBe(Number(bill.grand_total));
      // The stored detail of a real bill (charges and rounding) passes the same check the queue and the dispatcher apply.
      expect(receiptDetailError(detail as never)).toBeNull();
    });
  });

  it("does not draw a struk whose stored detail has lost its number, total or link, and marks it failed", async () => {
    vi.stubEnv("ORDER_BASE_URL", BASE);
    await platformSwitch(true);
    const { id, phone } = await guestOrder();
    await addEmail(phone, "rusak@contoh.test", true);
    await reapply(id);
    await db.updateTable("crm_messages").set({ receipt: JSON.stringify({ orderNo: "", branch: "x", lines: [{ name: "Kopi", qty: 1, lineTotal: 1, depth: 0 }], subtotal: 1, discount: 0, total: 1, link: "" }) }).where("dedupe_key", "=", `receipt-email:${id}`).execute();
    const sent: unknown[] = [];
    const { dispatchDueMessages } = await import("@/server/crm/messaging");
    await dispatchDueMessages(crmDb(db), { channels: ["email"], send: async (m) => (sent.push(m), { providerMessageId: "x" }) }, new Date(NOON.getTime() + 3 * 3600_000), 100, { env: { CRM_UNSUBSCRIBE_SECRET: "d".repeat(40), SITE_URL: "https://servana.example.id" } });
    expect(sent.filter((m) => (m as { to: string }).to === "rusak@contoh.test")).toEqual([]);
    const row = await db.selectFrom("crm_messages").select(["status", "error"]).where("dedupe_key", "=", `receipt-email:${id}`).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "failed", error: expect.stringContaining("tidak dikirim") });
  });
});

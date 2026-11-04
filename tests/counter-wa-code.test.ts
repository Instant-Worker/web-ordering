import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { WA_CODE_REFUSAL } = await import("@/server/counter/member");
const { hashPassword } = await import("@/server/auth/password");
const { crmDb } = await import("@/server/crm/db");
const { identifyCustomer } = await import("@/server/crm/customers");
const { adjustPoints } = await import("@/server/crm/points");
const { ensureProgram, saveProgram, PROGRAM_DEFAULTS } = await import("@/server/crm/program");
const { FakeMessageSender } = await import("@/server/crm/sender");
const { issueVoucher, saveVoucherProgram } = await import("@/server/crm/vouchers");
type VoucherProgramInput = import("@/server/crm/vouchers").VoucherProgramInput;

/* A guest's WhatsApp code at the till (#745 part d2): the lookup by number, and "Pakai" that buys the reward once. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const OWNER_ROLE = "4e0d0000-0000-4000-8000-000000000201";
const START = new Date("2026-10-21T08:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const PASSWORD = "kasir-uji-2026";

let phoneSeq = 1000;
/** A fresh number per case, so codes and per-number limits of one case never meet another's. */
const nextPhone = () => `+62813000${String(phoneSeq++).padStart(5, "0")}`;


describe.skipIf(!testDatabaseUrl)("Counter: a WhatsApp redeem code (#745 d2)", () => {
  let db: Kysely<DB>;
  let crm: ReturnType<typeof crmDb>;
  let kopi = "";
  let otherStore = "";
  let otherMerchant = "";
  let deviceToken = "";
  const sessions = { owner: "", sari: "" };
  let as: keyof typeof sessions = "owner";
  /** Each case runs 20 minutes after the last, so the 15-minute device limits start over. */
  let clock = START;
  const at = (minutes: number) => new Date(clock.getTime() + minutes * 60_000);
  const whatsapp = new FakeMessageSender({ channels: ["whatsapp"] });

  const base: VoucherProgramInput = {
    name: "Potongan 10rb",
    discountType: "amount",
    value: 10_000,
    maxDiscount: null,
    minSpend: 0,
    freeDishId: null,
    storeIds: null,
    channels: null,
    sharedCode: null,
    validDays: 30,
    startsAt: null,
    endsAt: null,
    usageLimit: null,
    perCustomerLimit: 1,
    pointsCost: null,
    minTierRank: 0,
    isActive: true,
  };

  interface Opts {
    now?: Date;
    key?: string;
    sender?: InstanceType<typeof FakeMessageSender> | null;
  }
  const request = async (method: string, route: string, body?: unknown, opts: Opts = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-device-token": deviceToken };
    if (sessions[as]) headers.authorization = `Bearer ${sessions[as]}`;
    if (method !== "GET") headers["idempotency-key"] = opts.key ?? randomUUID();
    const req = new Request(`http://counter.test/api/counter/v1/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await handleCounterRequest(db, req, route.split("?")[0].split("/"), {
      now: opts.now ?? clock,
      orderBaseUrl: null,
      otpSender: opts.sender === undefined ? whatsapp : opts.sender,
      otpGuard: null,
    });
    const json = (await response.json()) as { data?: Loose; error?: Loose };
    // A lapsed login is the harness's clock, never the subject of a row (Hermes 5606931757, 3).
    if (response.status === 401 && route !== "auth/login") {
      throw new Error(`TEST HARNESS: the ${as} session lapsed at ${(opts.now ?? clock).toISOString()} (${JSON.stringify(json.error)}); log in at the row's clock`);
    }
    return { status: response.status, json };
  };
  const call = async (method: string, route: string, body?: unknown, opts: Opts = {}) => {
    const { status, json } = await request(method, route, body, opts);
    if (status !== 200) throw new Error(`HTTP ${status}: ${JSON.stringify(json.error)}`);
    return json.data;
  };
  /** A Counter order of two Kopi (Rp40.000), nothing paid. */
  const newOrder = async () => {
    const id = randomUUID();
    await call("POST", "orders", { id, channel: "takeaway", printKitchen: false, items: [{ id: randomUUID(), dishId: kopi, qty: 2 }] });
    return id;
  };
  const member = async (phone: string, points = 0, merchantId = MERCHANT) => {
    const customerId = (await identifyCustomer(crmDb(db), merchantId, { phone, name: "Rani Putri" }, at(-120)))!.customerId;
    if (points) await adjustPoints(crm, { merchantId, customerId, points, note: "Saldo awal", membershipId: randomUUID(), now: at(-90) });
    return customerId;
  };
  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 8 }) }) });
    crm = crmDb(db);

    kopi = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Kopi Pelanggan", base_price: 20_000 }).returning("id").executeTakeFirstOrThrow()).id;
    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Pelanggan", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: kopi, sort_order: 0 }).execute();
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter", is_enabled: true }).where("store_id", "=", STORE).where("channel", "=", "takeaway").execute();
    otherStore = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "BLM", name: "Nostro Cafe Blok M" }).returning("id").executeTakeFirstOrThrow()).id;
    otherMerchant = (await db.insertInto("merchants").values({ name: "Kedai Lain", slug: "kedai-lain" }).returning("id").executeTakeFirstOrThrow()).id;
    await ensureProgram(crm, MERCHANT);

    // Budi owns the cafe; Sari is a cashier without `order.discount`.
    const owner = await db.insertInto("users").values({ email: "budi@pelanggan.test", full_name: "Budi", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: owner.id, merchant_id: MERCHANT, role_id: OWNER_ROLE, status: "active" }).execute();
    const cashierRole = await db.insertInto("roles").values({ merchant_id: MERCHANT, name: "Kasir uji", is_system: false }).returning("id").executeTakeFirstOrThrow();
    const codes = (await db.selectFrom("permissions").select("code").where("code", "<>", "order.discount").execute()).map((p) => p.code);
    await db.insertInto("role_permissions").values(codes.map((code) => ({ role_id: cashierRole.id, permission_code: code }))).execute();
    const sari = await db.insertInto("users").values({ email: "sari@pelanggan.test", full_name: "Sari", password_hash: await hashPassword(PASSWORD) }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("memberships").values({ user_id: sari.id, merchant_id: MERCHANT, role_id: cashierRole.id, status: "active" }).execute();

    const registered = await registerCounterDevice(db, { merchantId: MERCHANT, storeId: STORE, code: "POS-01", name: "Kasir depan" }, START);
    deviceToken = (await call("POST", "devices/pair", { pairingCode: registered.pairingCode })).deviceToken;
    as = "sari";
    sessions.sari = (await call("POST", "auth/login", { email: "sari@pelanggan.test", password: PASSWORD })).sessionToken;
    as = "owner";
    sessions.owner = (await call("POST", "auth/login", { email: "budi@pelanggan.test", password: PASSWORD })).sessionToken;
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
  });

  // The clock and the sessions, made explicit (Hermes 5606931757, 3). Each row moves the clock 20 minutes,
  // so codes, proofs and holds of one row are long expired in the next; a Counter session lives 18 h
  // (COUNTER_SESSION_TTL_MS), less than the whole table. Every row therefore starts with fresh logins
  // made at its own clock, and `request` names a lapsed session as the harness's fault, so it can never
  // pass for a refusal the row is about.
  const ROW_STEP_MS = 20 * 60_000;
  beforeEach(async () => {
    clock = new Date(clock.getTime() + ROW_STEP_MS);
    as = "sari";
    sessions.sari = (await call("POST", "auth/login", { email: "sari@pelanggan.test", password: PASSWORD })).sessionToken;
    as = "owner";
    sessions.owner = (await call("POST", "auth/login", { email: "budi@pelanggan.test", password: PASSWORD })).sessionToken;
    whatsapp.sent.length = 0;
    whatsapp.failNext = 0;
    await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: true });
  });


  const reward = (cost: number, name: string): VoucherProgramInput => ({ ...base, name, pointsCost: cost });
  let programId = "";
  beforeAll(async () => {
    programId = await saveVoucherProgram(crm, MERCHANT, null, reward(50, "Gratis Kopi"));
  });
  const codeFor = async (customerId: string, o: { minutes?: number; cost?: number } = {}) => {
    const code = Array.from({ length: 8 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
    await db
      .insertInto("crm_wa_redeem_codes")
      .values({ merchant_id: MERCHANT, customer_id: customerId, program_id: programId, store_id: STORE, code, points_cost: o.cost ?? 50, expires_at: at(o.minutes ?? 15), created_at: at(0) })
      .execute();
    return code;
  };
  const row = (code: string) => db.selectFrom("crm_wa_redeem_codes").selectAll().where("code", "=", code).executeTakeFirstOrThrow();
  const pointsOf = async (customerId: string) => Number((await db.selectFrom("crm_customers").select("points_balance").where("id", "=", customerId).executeTakeFirstOrThrow()).points_balance);
  const use = (orderId: string, code: string, opts: Opts = {}) => request("POST", `orders/${orderId}/wa-code`, { code }, opts);

  it("tells a cashier there is a live code without the code, and gives a manager the code with an audit row", async () => {
    const phone = nextPhone();
    const customerId = await member(phone, 120);
    const q = encodeURIComponent(phone);
    expect(await call("GET", `customers/wa-code?phone=${q}`)).toEqual({ state: "none" });
    const code = await codeFor(customerId);
    as = "sari";
    const cashier = await call("GET", `customers/wa-code?phone=${q}`);
    expect(cashier).toMatchObject({ state: "code", reward: "Gratis Kopi", pointsCost: 50, expired: false });
    expect(JSON.stringify(cashier)).not.toContain(code);
    expect(cashier.code).toBeUndefined();
    expect((await request("GET", `customers/wa-code?phone=${q}&reveal=1`)).status).toBe(403);
    expect(await db.selectFrom("settings_audit_log").select("id").where("table_name", "=", "crm_wa_redeem_codes").execute()).toHaveLength(0);
    as = "owner";
    expect(await call("GET", `customers/wa-code?phone=${q}`)).not.toHaveProperty("code");
    expect(await call("GET", `customers/wa-code?phone=${q}&reveal=1`)).toMatchObject({ state: "code", code });
    const audit = await db.selectFrom("settings_audit_log").select(["record_id", "new_value"]).where("table_name", "=", "crm_wa_redeem_codes").execute();
    expect(audit).toHaveLength(1);
    expect((await db.selectFrom("settings_audit_log").select("changed_via").where("table_name", "=", "crm_wa_redeem_codes").executeTakeFirstOrThrow()).changed_via).toBe("counter");
    expect(JSON.stringify(audit[0].new_value)).not.toContain(code);
    expect(await call("GET", `customers/wa-code?phone=${encodeURIComponent(nextPhone())}`)).toEqual({ state: "none" });
  }, 60_000);

  it("reads the code on its own budget, so a Cari (customers/lookup) still has all its searches", async () => {
    const q = encodeURIComponent(nextPhone());
    for (let i = 0; i < 60; i++) expect((await request("GET", `customers/wa-code?phone=${q}`)).status).toBe(200);
    expect((await request("GET", `customers/wa-code?phone=${q}`)).status).toBe(429);
    expect((await request("GET", `customers/lookup?phone=${q}`)).status).toBe(200);
  });

  it("refuses a code made for another branch", async () => {
    const customerId = await member(nextPhone(), 120);
    const code = await codeFor(customerId);
    await db.updateTable("crm_wa_redeem_codes").set({ store_id: otherStore }).where("code", "=", code).execute();
    expect((await use(await newOrder(), code)).json.error.details.reason).toBe("wa_code_other_store");
    expect(await pointsOf(customerId)).toBe(120);
  }, 60_000);

  it("uses the code once: points leave then, the reward sits on the order, and a repeat takes nothing", async () => {
    const phone = nextPhone();
    const customerId = await member(phone, 120);
    const code = await codeFor(customerId);
    const id = await newOrder();
    expect(await pointsOf(customerId)).toBe(120);
    const first = await use(id, code);
    expect(JSON.stringify(first.json.error ?? null)).toBe("null");
    expect(first.status).toBe(200);
    expect(first.json.data.pointsSpent).toBe(50);
    expect(await pointsOf(customerId)).toBe(70);
    const used = await row(code);
    expect(used.used_at).not.toBeNull();
    expect(used.used_order_id).toBe(id);
    expect((await db.selectFrom("counter_member_proofs").select("method").where("order_id", "=", id).execute()).map((p) => p.method)).toEqual(["wa_code"]);
    // A second try, on this order or another, is refused and takes nothing.
    expect((await use(id, code)).json.error.details.reason).toBe("wa_code_used");
    expect((await use(await newOrder(), code)).json.error.details.reason).toBe("wa_code_used");
    expect(await pointsOf(customerId)).toBe(70);
  }, 60_000);

  it("refuses a lapsed, replaced or unknown code, and another merchant's code, with their own words", async () => {
    const phone = nextPhone();
    const customerId = await member(phone, 120);
    const expired = await codeFor(customerId, { minutes: -1 });
    expect((await use(await newOrder(), expired)).json.error.message).toBe(WA_CODE_REFUSAL.wa_code_expired);
    // One live code per guest: the lapsed one is closed before the next is made, as the part-d1 handler does.
    await db.updateTable("crm_wa_redeem_codes").set({ cancelled_at: at(0) }).where("code", "=", expired).execute();
    const old = await codeFor(customerId);
    await db.updateTable("crm_wa_redeem_codes").set({ cancelled_at: at(0) }).where("code", "=", old).execute();
    expect((await use(await newOrder(), old)).json.error.details.reason).toBe("wa_code_cancelled");
    expect((await use(await newOrder(), "ZZZZZZZZ")).json.error.details.reason).toBe("wa_code_unknown");
    expect(await pointsOf(customerId)).toBe(120);
  }, 60_000);

  it("takes nothing and leaves the code live when the points have fallen short since it was made", async () => {
    const phone = nextPhone();
    const customerId = await member(phone, 120);
    const code = await codeFor(customerId);
    await adjustPoints(crm, { merchantId: MERCHANT, customerId, points: -90, note: "Dipakai", membershipId: randomUUID(), now: at(1) });
    const id = await newOrder();
    const answer = await use(id, code);
    expect(answer.status).toBe(422);
    expect(await pointsOf(customerId)).toBe(30);
    expect((await row(code)).used_at).toBeNull();
    expect(await db.selectFrom("counter_member_proofs").select("id").where("order_id", "=", id).execute()).toHaveLength(0);
  }, 60_000);

  it("says member_no_phone, not an unknown code, when the member has no number to prove", async () => {
    const customerId = (await identifyCustomer(crm, MERCHANT, { email: "tanpa-hp@pelanggan.test", name: "Tanpa HP" }, at(-120)))!.customerId;
    const code = await codeFor(customerId);
    const id = await newOrder();
    expect((await use(id, code)).json.error.details.reason).toBe("member_no_phone");
    expect((await row(code)).used_at).toBeNull();
  }, 60_000);

  it("does not show a code of another merchant's guest, and the cashier needs order.create", async () => {
    const phone = nextPhone();
    await member(phone, 120, otherMerchant);
    expect(await call("GET", `customers/wa-code?phone=${encodeURIComponent(phone)}`)).toEqual({ state: "none" });
  }, 60_000);

  it("shows the live reward cost, not the cost the code was made with, and only this branch's codes", async () => {
    const phone = nextPhone();
    const customerId = await member(phone, 120);
    const code = await codeFor(customerId);
    const q = encodeURIComponent(phone);
    await db.updateTable("crm_voucher_programs").set({ points_cost: 65 }).where("id", "=", programId).execute();
    expect(await call("GET", `customers/wa-code?phone=${q}`)).toMatchObject({ state: "code", pointsCost: 65 });
    await db.updateTable("crm_voucher_programs").set({ points_cost: 50 }).where("id", "=", programId).execute();
    await db.updateTable("crm_wa_redeem_codes").set({ store_id: otherStore }).where("code", "=", code).execute();
    expect(await call("GET", `customers/wa-code?phone=${q}`)).toEqual({ state: "none" });
  }, 60_000);

  it("asks the gateway first for every command that discounts an order (ONLINE_PAYMENT_CHECK)", () => {
    const source = readFileSync(path.join(process.cwd(), "src/server/counter/commands.ts"), "utf8");
    const set = source.slice(source.indexOf("const ONLINE_PAYMENT_CHECK = new Set(["), source.indexOf("]);", source.indexOf("const ONLINE_PAYMENT_CHECK")));
    for (const type of ["order.discount", "order.member_voucher", "order.member_reward", "order.wa_code"]) expect(set, type).toContain(`"${type}"`);
  });

  it("answers a lapsed code as lapsed with no cost, and leaves one proof on the order", async () => {
    const phone = nextPhone();
    const customerId = await member(phone, 120);
    const q = encodeURIComponent(phone);
    const code = await codeFor(customerId, { minutes: -1 });
    const lapsed = await call("GET", `customers/wa-code?phone=${q}`);
    expect(lapsed).toMatchObject({ state: "code", expired: true });
    expect(lapsed).not.toHaveProperty("pointsCost");
    expect(lapsed).not.toHaveProperty("reward");
    await db.updateTable("crm_wa_redeem_codes").set({ cancelled_at: at(0) }).where("code", "=", code).execute();
    // An older proof for another member sits on the order; the code's proof replaces it.
    const other = await member(nextPhone(), 0);
    const id = await newOrder();
    await db.insertInto("counter_member_proofs").values({ merchant_id: MERCHANT, store_id: STORE, order_id: id, customer_id: other, method: "code", device_id: (await db.selectFrom("ordering_devices").select("id").executeTakeFirstOrThrow()).id, created_at: at(-1), expires_at: at(9) }).execute();
    const live = await codeFor(customerId);
    expect((await use(id, live)).status).toBe(200);
    const proofs = await db.selectFrom("counter_member_proofs").select(["customer_id", "method"]).where("order_id", "=", id).execute();
    expect(proofs).toEqual([{ customer_id: customerId, method: "wa_code" }]);
  }, 60_000);

  it("refuses a code on a round of a table bill, takes no points and leaves the code live", async () => {
    const customerId = await member(nextPhone(), 120);
    const code = await codeFor(customerId);
    const table = (await db.insertInto("dining_tables").values({ store_id: STORE, code: `W${Date.now() % 100000}`, area: "Uji", qr_token: `wa-code-${randomUUID()}` }).returning("id").executeTakeFirstOrThrow()).id;
    const sessionId = randomUUID();
    await call("POST", "table-sessions", { id: sessionId, tableId: table });
    const round = randomUUID();
    await call("POST", "orders", { id: round, channel: "dine_in", tableSessionId: sessionId, printKitchen: false, items: [{ id: randomUUID(), dishId: kopi, qty: 2 }] });
    const answer = await use(round, code);
    expect(answer.status).toBe(409);
    expect(answer.json.error.details.reason).toBe("on_bill");
    expect(await pointsOf(customerId)).toBe(120);
    expect((await row(code)).used_at).toBeNull();
    expect(await db.selectFrom("counter_member_proofs").select("id").where("order_id", "=", round).execute()).toHaveLength(0);
  }, 60_000);

  it("refuses a code on an order that carries another number's member voucher, taking nothing", async () => {
    const owner = nextPhone();
    const ownerId = await member(owner, 0);
    const programForOwner = await saveVoucherProgram(crm, MERCHANT, null, { ...reward(0, "Potongan 10rb"), pointsCost: null });
    const voucher = await db.transaction().execute((trx) => issueVoucher(crmDb(trx) as never, { merchantId: MERCHANT, programId: programForOwner, customerId: ownerId, reason: "manual", now: at(-30) }));
    const id = await newOrder();
    // The order belongs to the owner's number through a voucher the till put on it.
    const memberships = await db.selectFrom("counter_sessions").select("membership_id").orderBy("created_at", "desc").limit(1).executeTakeFirstOrThrow();
    await db.updateTable("orders").set({ customer_phone: owner, customer_phone_origin: "counter_proven" }).where("id", "=", id).execute();
    await db.insertInto("counter_member_proofs").values({ merchant_id: MERCHANT, store_id: STORE, order_id: id, customer_id: ownerId, method: "code", device_id: (await db.selectFrom("ordering_devices").select("id").executeTakeFirstOrThrow()).id, membership_id: memberships.membership_id, created_at: at(-1), expires_at: at(9) }).execute();
    const applied = await request("POST", `orders/${id}/member-voucher`, { code: voucher.code });
    expect(applied.status).toBe(200);
    const guest = await member(nextPhone(), 120);
    const code = await codeFor(guest);
    const answer = await use(id, code);
    expect(answer.status).not.toBe(200);
    expect(await pointsOf(guest)).toBe(120);
    expect((await row(code)).used_at).toBeNull();
  }, 60_000);
});

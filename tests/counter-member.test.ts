import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { registerCounterDevice } = await import("@/server/counter/auth");
const { handleCounterRequest } = await import("@/server/counter/http");
const { COUNTER_CODE_MINUTES, ONE_VOUCHER_REFUSAL, PROOF_MINUTES, STAMP_MODE_REFUSAL } = await import("@/server/counter/member");
const { hashPassword } = await import("@/server/auth/password");
const { crmDb } = await import("@/server/crm/db");
const { maskPhone } = await import("@/server/crm/contact");
const { eraseCustomer, identifyCustomer, recordConsent } = await import("@/server/crm/customers");
const { issueMemberToken } = await import("@/server/crm/members");
const { adjustPoints } = await import("@/server/crm/points");
const { ensureProgram, saveProgram, PROGRAM_DEFAULTS } = await import("@/server/crm/program");
const { memberIdForPhone, startGuestSession } = await import("@/server/crm/guest");
const { saveAutomation, saveTemplate } = await import("@/server/crm/messaging");
const { FakeMessageSender } = await import("@/server/crm/sender");
const { issueVoucher, releaseExpiredVoucherHolds, saveVoucherProgram } = await import("@/server/crm/vouchers");
const { counterOtpText, openWaPayload } = await import("@/server/crm/providers/openwa");
const { purgeMemberProofs } = await import("@/server/counter/member-holds");
const { buildOrderSnapshot, runCrmTick } = await import("@/server/crm-bridge");
const { EXPIRY_GRACE_MS } = await import("@/server/payments/settlement");
const { createTestPass } = await import("@/server/order/test-orders");
const { scoreShifts, shiftAnomalyDetail } = await import("@/server/anomaly/shifts");
const { RULES_VERSION } = await import("@/lib/anomaly/rules");
const { parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
type VoucherProgramInput = import("@/server/crm/vouchers").VoucherProgramInput;

/*
 * The guest at the till (#403, ADR-077), one case per row of the decision table in
 * docs/plans/2026-10-21-403-counter-customer-redeem.md, each with its side effect checked: lookup
 * (L), proof by WhatsApp code or member QR (V), using a voucher or reward on the order (R), removing
 * it (D), paying or cancelling (P), and the shift anomaly (A). Then the privacy guard: no answer the
 * cashier gets carries the full number, the history or the ledger.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON answers are read loosely; the assertions are the check
type Loose = any;

/** Raised by `noLeak` when an answer carries something the cashier must not see. */
class LeakError extends Error {}

/**
 * The privacy guard (#403): an answer to the cashier never holds the full number (any spelling of its
 * digits), a ledger or history, or the member's own id.
 */
function noLeak(answer: unknown, phone: string, customerId?: string) {
  const text = JSON.stringify(answer);
  const digits = phone.replace(/\D/g, "");
  for (const form of [digits, digits.replace(/^62/, "0"), digits.replace(/^62/, "")]) {
    if (text.replace(/\D/g, " ").split(/\s+/).includes(form)) throw new LeakError(`full number ${form} in ${text}`);
  }
  for (const key of ["ledger", "history", "orders", "lots", "email", "birth", "fullName", "full_name"]) {
    if (text.includes(`"${key}"`)) throw new LeakError(`"${key}" in ${text}`);
  }
  if (customerId && text.includes(customerId)) throw new LeakError(`customer id in ${text}`);
}

describe.skipIf(!testDatabaseUrl)("Counter: the guest at the till (#403)", () => {
  let db: Kysely<DB>;
  let crm: ReturnType<typeof crmDb>;
  let kopi = "";
  let otherStore = "";
  let otherMerchant = "";
  let deviceToken = "";
  let deviceId = "";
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
  /** The refusal as `status:code:reason`, so a table row reads as one string. */
  const refusal = async (method: string, route: string, body?: unknown, opts: Opts = {}) => {
    const { status, json } = await request(method, route, body, opts);
    if (status === 200) return "ok";
    return `${status}:${json.error.code}${json.error.details?.reason ? `:${json.error.details.reason}` : ""}`;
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
  const personalVoucher = async (customerId: string, input: Partial<VoucherProgramInput> = {}) => {
    const programId = await saveVoucherProgram(crm, MERCHANT, null, { ...base, ...input });
    const voucher = await db.transaction().execute((trx) => issueVoucher(crmDb(trx) as never, { merchantId: MERCHANT, programId, customerId, reason: "manual", now: at(-60) }));
    return { programId, code: voucher.code, id: voucher.id };
  };
  /** "Kirim kode" and the guest reading it out. A second code for a number is sent a minute later, as at a real till. */
  const proveByCode = async (orderId: string, phone: string, now = clock) => {
    await call("POST", `orders/${orderId}/member/code`, { phone }, { now });
    const code = whatsapp.sent.at(-1)!.otp!.code;
    return call("POST", `orders/${orderId}/member/verify`, { phone, code }, { now });
  };
  const proofs = (orderId: string) => db.selectFrom("counter_member_proofs").selectAll().where("order_id", "=", orderId).execute();
  const redemptions = (orderId: string) =>
    db.selectFrom("crm_voucher_redemptions").select(["status", "voucher_id", "hold_expires_at", "discount_amount"]).where("source_order_id", "=", orderId).orderBy("created_at").execute();
  const voucherStatus = async (id: string) => (await db.selectFrom("crm_vouchers").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status;
  const pointsOf = async (customerId: string) =>
    Number(
      (await db.selectFrom("crm_point_lots").select((eb) => eb.fn.coalesce(eb.fn.sum<string>("points_remaining"), eb.lit(0)).as("p")).where("customer_id", "=", customerId).executeTakeFirstOrThrow()).p,
    );
  const order = (id: string) => db.selectFrom("orders").select(["customer_phone", "discount_total", "grand_total"]).where("id", "=", id).executeTakeFirstOrThrow();
  /** A till hold's expiry (Hermes on #607): the store's payment timeout plus one business day. */
  const holdUntil = async (now: Date) => {
    const row = await db.selectFrom("effective_store_settings").select("payment_timeout_min").where("store_id", "=", STORE).executeTakeFirstOrThrow();
    return new Date(now.getTime() + (row.payment_timeout_min! + 24 * 60) * 60_000);
  };
  /** A gateway payment still open: the guest's own checkout (no device) or a QRIS the counter showed. */
  const gatewayPayment = async (target: { order_id: string } | { table_session_id: string }, expiresAt: Date, device: string | null) => {
    const integration =
      (await db.selectFrom("integrations").select("id").where("merchant_id", "=", MERCHANT).where("provider_code", "=", "midtrans").executeTakeFirst()) ??
      (await db.insertInto("integrations").values({ merchant_id: MERCHANT, provider_code: "midtrans" }).returning("id").executeTakeFirstOrThrow());
    const method = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow();
    const row = await db
      .insertInto("payments")
      .values({ ...target, merchant_payment_method_id: method.id, integration_id: integration.id, device_id: device, amount: 30_000, status: "pending", expires_at: expiresAt, idempotency_key: randomUUID() })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  };
  /** The kitchen served it and the counter was paid in full: the order is completed, so it earns (ADR-019). */
  const serveAndPay = async (orderId: string, amount: number) => {
    await db.updateTable("order_items").set({ kitchen_status: "served" }).where("order_id", "=", orderId).execute();
    await payCash(orderId, amount);
    expect((await db.selectFrom("orders").select("status").where("id", "=", orderId).executeTakeFirstOrThrow()).status).toBe("completed");
  };
  /** A Servana Order takeaway paid at the counter: logged in with a code (`proven`) or a number typed. */
  const webOrder = async (who: { proven?: string; typed?: string }) => {
    const token = who.proven
      ? (await startGuestSession(crmDb(db), { merchantId: MERCHANT, phone: who.proven, now: clock, verified: true, rewardOnSale: async () => true })).token
      : null;
    const cart = { channel: "takeaway" as const, items: [{ dishId: kopi, qty: 2, note: null, options: [] }] };
    const quoted = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart as never, clock, token);
    const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), ...cart, customerName: "Tamu Web", customerPhone: who.typed ?? null, expectedGrandTotal: quoted.grandTotal });
    return (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, clock, { memberToken: token })).order.id;
  };
  /** A Counter order made from a cart whose number the cashier typed. */
  const cartOrder = async (phone: string) => {
    const id = randomUUID();
    await call("POST", "orders", { id, channel: "takeaway", printKitchen: false, customerPhone: phone, items: [{ id: randomUUID(), dishId: kopi, qty: 2 }] });
    return id;
  };
  const originOf = (id: string) => db.selectFrom("orders").select(["customer_phone", "customer_phone_origin"]).where("id", "=", id).executeTakeFirstOrThrow();
  const numberEvents = (id: string) =>
    db.selectFrom("counter_customer_number_events").select(["source", "phone_masked", "previous_phone_masked"]).where("order_id", "=", id).orderBy("created_at").orderBy("seq").execute();
  const audits = async (id: string) =>
    (await db.selectFrom("settings_audit_log").select(["old_value", "new_value"]).where("table_name", "=", "orders").where("record_id", "=", id).orderBy("id").execute()).map((r) => ({ old: r.old_value, new: r.new_value }));
  const messagesTo = (phone: string) => db.selectFrom("crm_messages").select(["id", "body"]).where("to_address", "=", phone).execute();
  /** The way a cashier types it, 08…; the server keeps +62… */
  const localForm = (phone: string) => `0${phone.slice(3)}`;
  const payCash = (orderId: string, amount: number) => call("POST", "payments", { id: randomUUID(), orderId, method: "cash_at_counter", amount, tendered: amount });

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
    deviceId = registered.deviceId;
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

  afterAll(async () => {
    await db?.destroy();
  });

  // ------------------------------------------------------------------ The decision table
  const rows: { row: string; run: () => Promise<void> }[] = [
    // ---- Lookup: typing the number, before any proof.
    {
      row: "L1 an active member: masked name and level, nothing else",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const answer = await call("GET", `customers/lookup?phone=${encodeURIComponent(phone)}`);
        expect(answer).toMatchObject({ state: "member", phone: maskPhone(phone), name: "Ran***", mode: "points" });
        expect(Object.keys(answer).sort()).toEqual(["mode", "name", "phone", "state", "tier"]);
        noLeak(answer, phone, customerId);
      },
    },
    {
      row: "L2 a number with no member, and an erased guest, answer the same 'new'",
      run: async () => {
        const stranger = nextPhone();
        expect(await call("GET", `customers/lookup?phone=${encodeURIComponent(stranger)}`)).toEqual({ state: "new", phone: maskPhone(stranger) });
        const erased = nextPhone();
        await eraseCustomer(crm, MERCHANT, await member(erased, 100), null, at(-1));
        expect(await call("GET", `customers/lookup?phone=${encodeURIComponent(erased)}`)).toEqual({ state: "new", phone: maskPhone(erased) });
        // Another merchant's member is a stranger here.
        const elsewhere = nextPhone();
        await member(elsewhere, 0, otherMerchant);
        expect((await call("GET", `customers/lookup?phone=${encodeURIComponent(elsewhere)}`)).state).toBe("new");
      },
    },
    {
      row: "L3 the points programme off answers 'off' before any lookup",
      run: async () => {
        const phone = nextPhone();
        await member(phone);
        await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, isActive: false });
        expect(await call("GET", `customers/lookup?phone=${encodeURIComponent(phone)}`)).toEqual({ state: "off" });
      },
    },
    {
      row: "L4 too many lookups from one device: 429, and a bad number is 400",
      run: async () => {
        for (let i = 0; i < 60; i++) await call("GET", `customers/lookup?phone=${encodeURIComponent(nextPhone())}`);
        expect(await refusal("GET", `customers/lookup?phone=${encodeURIComponent(nextPhone())}`)).toBe("429:rate_limited");
        expect(await refusal("GET", "customers/lookup?phone=12", undefined, { now: at(16) })).toBe("400:invalid_input");
      },
    },

    // ---- Verification: a code the guest reads out, or their member QR.
    {
      row: "V1 Kirim kode with WhatsApp: code_sent to the masked number, a code row lasting what its message says",
      run: async () => {
        const phone = nextPhone();
        await member(phone);
        const id = await newOrder();
        const answer = await call("POST", `orders/${id}/member/code`, { phone });
        expect(answer).toMatchObject({ state: "code_sent", phone: maskPhone(phone) });
        expect(new Date(answer.expiresAt).getTime() - clock.getTime()).toBe(COUNTER_CODE_MINUTES * 60_000);
        expect(whatsapp.sent.at(-1)).toMatchObject({ to: phone, channel: "whatsapp" });
        expect(whatsapp.sent.at(-1)!.otp!.code).toMatch(/^\d{6}$/);
        const otp = await db.selectFrom("crm_phone_otps").select(["sent_at", "consumed_at"]).where("phone", "=", phone).executeTakeFirstOrThrow();
        expect(otp.sent_at).not.toBeNull();
        expect(otp.consumed_at).toBeNull();
        noLeak(answer, phone);
        // The number's own limit is the guest page's: 3 codes in 15 minutes, the till cannot add more.
        await call("POST", `orders/${id}/member/code`, { phone });
        await call("POST", `orders/${id}/member/code`, { phone });
        expect(await refusal("POST", `orders/${id}/member/code`, { phone })).toBe("429:rate_limited");
      },
    },
    {
      row: "V2 Kirim kode without WhatsApp: verification_unavailable, nothing written",
      run: async () => {
        const phone = nextPhone();
        const id = await newOrder();
        expect(await refusal("POST", `orders/${id}/member/code`, { phone }, { sender: null })).toBe("409:unavailable:verification_unavailable");
        expect(await db.selectFrom("crm_phone_otps").select("id").where("phone", "=", phone).execute()).toEqual([]);
      },
    },
    {
      row: "V3 sending fails: send_failed, and that code can never be entered",
      run: async () => {
        const phone = nextPhone();
        await member(phone);
        const id = await newOrder();
        whatsapp.failNext = 1;
        expect(await refusal("POST", `orders/${id}/member/code`, { phone })).toBe("409:unavailable:send_failed");
        const otp = await db.selectFrom("crm_phone_otps").select(["sent_at", "consumed_at"]).where("phone", "=", phone).executeTakeFirstOrThrow();
        expect(otp.sent_at).toBeNull();
        expect(await refusal("POST", `orders/${id}/member/verify`, { phone, code: "123456" })).toBe("422:unprocessable:code_no_code");
      },
    },
    {
      row: "V4 the right code: verified with the member view; a 10-minute proof; the number verified and on the order",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const voucher = await personalVoucher(customerId, { name: "Voucher V4" });
        const id = await newOrder();
        const view = await proveByCode(id, phone);
        expect(view).toMatchObject({ verified: true, phone: maskPhone(phone), member: { name: "Ran***", points: 500, mode: "points" }, applied: null });
        expect(view.member.vouchers.map((v: Loose) => v.code)).toContain(voucher.code);
        expect(Object.keys(view.member).sort()).toEqual(["mode", "name", "points", "rewards", "stampCard", "tier", "vouchers"]);
        const [proof] = await proofs(id);
        expect(proof).toMatchObject({ merchant_id: MERCHANT, store_id: STORE, customer_id: customerId, method: "code" });
        expect(proof.expires_at.getTime() - clock.getTime()).toBe(PROOF_MINUTES * 60_000);
        expect((await order(id)).customer_phone).toBe(phone);
        const identity = await db.selectFrom("crm_identities").select("verified_at").where("value", "=", phone).executeTakeFirstOrThrow();
        expect(identity.verified_at).not.toBeNull();
        noLeak(view, phone, customerId);
        // Read again while the proof lives; gone after it.
        expect((await call("GET", `orders/${id}/member`, undefined, { now: at(PROOF_MINUTES - 1) })).verified).toBe(true);
        expect(await call("GET", `orders/${id}/member`, undefined, { now: at(PROOF_MINUTES) })).toEqual({ verified: false, phone: maskPhone(phone), applied: null });
      },
    },
    {
      row: "V5 a wrong code is counted and stored; expired, too many and no code are named",
      run: async () => {
        const phone = nextPhone();
        await member(phone);
        const id = await newOrder();
        await call("POST", `orders/${id}/member/code`, { phone });
        const code = whatsapp.sent.at(-1)!.otp!.code;
        const wrong = code === "000000" ? "111111" : "000000";
        const first = await request("POST", `orders/${id}/member/verify`, { phone, code: wrong });
        expect(first.status).toBe(422);
        expect(first.json.error.details).toMatchObject({ reason: "code_wrong", attemptsLeft: 4 });
        // The refusal kept the try: the next wrong code has one fewer left.
        expect((await request("POST", `orders/${id}/member/verify`, { phone, code: wrong })).json.error.details.attemptsLeft).toBe(3);
        await request("POST", `orders/${id}/member/verify`, { phone, code: wrong });
        await request("POST", `orders/${id}/member/verify`, { phone, code: wrong });
        expect(await refusal("POST", `orders/${id}/member/verify`, { phone, code: wrong })).toBe("422:unprocessable:code_too_many");
        expect(await refusal("POST", `orders/${id}/member/verify`, { phone, code })).toBe("422:unprocessable:code_too_many");
        expect(await proofs(id)).toEqual([]);

        const late = nextPhone();
        await member(late);
        await call("POST", `orders/${id}/member/code`, { phone: late });
        const lateCode = whatsapp.sent.at(-1)!.otp!.code;
        expect(await refusal("POST", `orders/${id}/member/verify`, { phone: late, code: lateCode }, { now: at(COUNTER_CODE_MINUTES) })).toBe("422:unprocessable:code_expired");
        expect(await refusal("POST", `orders/${id}/member/verify`, { phone: nextPhone(), code: "123456" })).toBe("422:unprocessable:code_no_code");
        expect(await refusal("POST", `orders/${id}/member/verify`, { phone, code: "12ab" })).toBe("400:invalid_input");
        expect(await refusal("POST", `orders/${id}/member/verify`, { phone })).toBe("400:invalid_input");
      },
    },
    {
      row: "V6 a valid member QR: verified, the token used, a proof",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 120);
        const id = await newOrder();
        const { token } = await issueMemberToken(crm, MERCHANT, customerId, at(-1));
        const view = await call("POST", `orders/${id}/member/verify`, { memberToken: token });
        expect(view).toMatchObject({ verified: true, phone: maskPhone(phone), member: { points: 120 } });
        expect(await proofs(id)).toMatchObject([{ customer_id: customerId, method: "member_qr" }]);
        const used = await db.selectFrom("crm_member_tokens").select(["used_at", "used_device_id"]).where("customer_id", "=", customerId).executeTakeFirstOrThrow();
        expect(used.used_at).not.toBeNull();
        expect(used.used_device_id).not.toBeNull();
        expect((await order(id)).customer_phone).toBe(phone);
        noLeak(view, phone, customerId);
      },
    },
    {
      row: "V7 a used, expired, foreign or garbage QR: qr_invalid, no proof",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = await newOrder();
        const { token } = await issueMemberToken(crm, MERCHANT, customerId, at(-1));
        await call("POST", `orders/${id}/member/verify`, { memberToken: token });
        const other = await newOrder();
        expect(await refusal("POST", `orders/${other}/member/verify`, { memberToken: token })).toBe("422:unprocessable:qr_invalid");
        const expired = await issueMemberToken(crm, MERCHANT, customerId, at(-2));
        expect(await refusal("POST", `orders/${other}/member/verify`, { memberToken: expired.token })).toBe("422:unprocessable:qr_invalid");
        const foreign = await issueMemberToken(crm, otherMerchant, await member(nextPhone(), 0, otherMerchant), at(-1));
        expect(await refusal("POST", `orders/${other}/member/verify`, { memberToken: foreign.token })).toBe("422:unprocessable:qr_invalid");
        expect(await refusal("POST", `orders/${other}/member/verify`, { memberToken: "svm_bukan-token" })).toBe("422:unprocessable:qr_invalid");
        expect(await proofs(other)).toEqual([]);
      },
    },
    {
      row: "V8 the member erased between the code and its check: verified, member null, no proof, the number on the order",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = await newOrder();
        await call("POST", `orders/${id}/member/code`, { phone });
        const code = whatsapp.sent.at(-1)!.otp!.code;
        await eraseCustomer(crm, MERCHANT, customerId, null, clock);
        expect(await call("POST", `orders/${id}/member/verify`, { phone, code })).toEqual({ verified: true, phone: maskPhone(phone), member: null });
        expect(await proofs(id)).toEqual([]);
        expect((await order(id)).customer_phone).toBe(phone);
        expect(await call("GET", `orders/${id}/member`)).toEqual({ verified: false, phone: maskPhone(phone), applied: null });
      },
    },
    {
      row: "V8b M7: a number with no member, or an erased guest's, is a new guest: no_member, no code sent, nothing written",
      run: async () => {
        const fresh = nextPhone();
        const erased = nextPhone();
        await eraseCustomer(crm, MERCHANT, await member(erased), null, clock);
        const id = await newOrder();
        for (const phone of [fresh, erased]) {
          const { status, json } = await request("POST", `orders/${id}/member/code`, { phone });
          expect(`${status}:${json.error.details.reason}`).toBe("422:no_member");
          expect(json.error.message).toBe("Nomor ini belum punya poin, jadi kode tidak dikirim. Poin pesanan ini tetap masuk ke nomor ini.");
          expect(await db.selectFrom("crm_phone_otps").select("id").where("phone", "=", phone).execute()).toEqual([]);
          // The same answer as the lookup gives both: new.
          expect(await call("GET", `customers/lookup?phone=${encodeURIComponent(phone)}`)).toEqual({ state: "new", phone: maskPhone(phone) });
        }
        expect(whatsapp.sent).toEqual([]);
      },
    },
    {
      row: "V8c B2: the code message is the PM's, naming the brand and the store from settings, never Servana; stempel in stamp mode",
      run: async () => {
        const store = await db.selectFrom("stores").select("name").where("id", "=", STORE).executeTakeFirstOrThrow();
        const brand = await db.insertInto("brands").values({ merchant_id: MERCHANT, brand_name: "Kopi Uji Merek" }).returning("id").executeTakeFirstOrThrow();
        await db.updateTable("stores").set({ brand_id: brand.id }).where("id", "=", STORE).execute();
        try {
          const phone = nextPhone();
          await member(phone);
          const id = await newOrder();
          await call("POST", `orders/${id}/member/code`, { phone });
          const sent = whatsapp.sent.at(-1)!;
          const text = openWaPayload(sent).text;
          expect(text).toBe(
            `Kode Kopi Uji Merek kamu: ${sent.otp!.code}. Sebutkan kode ini ke kasir ${store.name} untuk melihat poin dan memakai voucher. Berlaku ${COUNTER_CODE_MINUTES} menit. Jangan bagikan kode ini lewat telepon atau chat.`,
          );
          expect(text).not.toMatch(/servana|staf kami/i);
        } finally {
          await db.updateTable("stores").set({ brand_id: null }).where("id", "=", STORE).execute();
        }
        expect(counterOtpText("123456", { brand: "Kedai *Stempel*", store: "Cabang Satu", unit: "stempel", minutes: 10 })).toBe(
          "Kode Kedai Stempel kamu: 123456. Sebutkan kode ini ke kasir Cabang Satu untuk melihat stempel dan memakai voucher. Berlaku 10 menit. Jangan bagikan kode ini lewat telepon atau chat.",
        );
      },
    },
    {
      row: "V9 a test order, another store's order and an unknown order are refused",
      run: async () => {
        const phone = nextPhone();
        const pass = await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, clock);
        const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: [{ dishId: kopi, qty: 1, note: null, options: [] }], customerName: "Uji", expectedGrandTotal: 20_000 });
        const test = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, clock, { testToken: pass.token })).order.id;
        expect(await refusal("POST", `orders/${test}/member/code`, { phone })).toBe("409:invalid_state:test_order");
        expect(await refusal("POST", `orders/${test}/member/verify`, { phone, code: "123456" })).toBe("409:invalid_state:test_order");
        expect(await refusal("GET", `orders/${test}/member`)).toBe("409:invalid_state:test_order");
        const elsewhere = await newOrder();
        await db.updateTable("orders").set({ store_id: otherStore }).where("id", "=", elsewhere).execute();
        expect(await refusal("POST", `orders/${elsewhere}/member/code`, { phone })).toBe("404:not_found");
        expect(await refusal("POST", `orders/${randomUUID()}/member/verify`, { phone, code: "123456" })).toBe("404:not_found");
        expect(whatsapp.sent).toEqual([]);
      },
    },

    // ---- Using a voucher or reward on the order.
    {
      row: "R1 a voucher with a live proof: the order repriced; held until the payment timeout plus a business day; the discount by this cashier",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId, { name: "Voucher R1" });
        const id = await newOrder();
        await proveByCode(id, phone);
        const answer = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        expect(answer).toMatchObject({ discountTotal: 10_000, grandTotal: 30_000 });
        expect(answer.discounts).toEqual([expect.objectContaining({ name: "Voucher R1", amount: 10_000, manual: false, memberVoucher: true })]);
        expect(await redemptions(id)).toEqual([{ status: "held", voucher_id: voucher.id, hold_expires_at: await holdUntil(clock), discount_amount: "10000" }]);
        expect(await voucherStatus(voucher.id)).toBe("active");
        const view = await call("GET", `orders/${id}/member`);
        expect(view.applied).toMatchObject({ name: "Voucher R1", amount: 10_000, removable: true });
        // A held voucher is not offered again.
        expect(view.member.vouchers.map((v: Loose) => v.code)).not.toContain(voucher.code);
        noLeak(answer, phone, customerId);
      },
    },
    {
      row: "R2 no proof, an expired proof, or a proof for another order: verification_required",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId);
        const proven = await newOrder();
        await proveByCode(proven, phone);
        const other = await newOrder();
        expect(await refusal("POST", `orders/${other}/member-voucher`, { code: voucher.code })).toBe("403:forbidden:verification_required");
        expect(await refusal("POST", `orders/${proven}/member-voucher`, { code: voucher.code }, { now: at(PROOF_MINUTES) })).toBe("403:forbidden:verification_required");
        expect(await redemptions(proven)).toEqual([]);
        expect(await redemptions(other)).toEqual([]);
      },
    },
    {
      row: "R3 a voucher that is not this guest's or does not fit: checkVoucher's refusal, nothing held",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const someoneElse = await personalVoucher(await member(nextPhone()), { name: "Voucher orang lain" });
        const expired = await personalVoucher(customerId, { name: "Voucher lama" });
        await db.updateTable("crm_vouchers").set({ expires_at: at(-1) }).where("id", "=", expired.id).execute();
        const used = await personalVoucher(customerId, { name: "Voucher terpakai" });
        await db.updateTable("crm_vouchers").set({ status: "used", used_at: at(-5) }).where("id", "=", used.id).execute();
        const minSpend = await personalVoucher(customerId, { name: "Voucher minimal", minSpend: 100_000 });
        const blokM = await personalVoucher(customerId, { name: "Voucher Blok M", storeIds: [otherStore] });
        const dineIn = await personalVoucher(customerId, { name: "Voucher makan di tempat", channels: ["dine_in"] });
        const heldElsewhere = await personalVoucher(customerId, { name: "Voucher dipegang" });
        const first = await newOrder();
        await proveByCode(first, phone);
        await call("POST", `orders/${first}/member-voucher`, { code: heldElsewhere.code });

        const id = await newOrder();
        await call("POST", `orders/${id}/member/verify`, { memberToken: (await issueMemberToken(crm, MERCHANT, customerId, clock)).token });
        for (const code of [someoneElse.code, expired.code, used.code, minSpend.code, blokM.code, dineIn.code, heldElsewhere.code, "TIDAKADA"]) {
          expect(await refusal("POST", `orders/${id}/member-voucher`, { code }), code).toMatch(/^422:unprocessable:/);
        }
        expect(await redemptions(id)).toEqual([]);
        expect((await order(id)).discount_total).toBe("0");
      },
    },
    {
      row: "R4 a second member voucher on the same order: one_voucher",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const a = await personalVoucher(customerId, { name: "Voucher A" });
        const b = await personalVoucher(customerId, { name: "Voucher B" });
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-voucher`, { code: a.code });
        expect(await refusal("POST", `orders/${id}/member-voucher`, { code: b.code })).toBe("409:invalid_state:one_voucher");
        expect((await redemptions(id)).map((r) => r.voucher_id)).toEqual([a.id]);
        // Nor can another guest's proof take over the order while A's voucher is on it.
        const other = nextPhone();
        await member(other);
        await call("POST", `orders/${id}/member/code`, { phone: other });
        expect(await refusal("POST", `orders/${id}/member/verify`, { phone: other, code: whatsapp.sent.at(-1)!.otp!.code })).toBe("409:invalid_state:one_voucher");
        expect((await order(id)).customer_phone).toBe(phone);
      },
    },
    {
      row: "R4b a bill promo on the order (a guest's QR order): bill_promo, never both (ADR-035)",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId);
        const id = await newOrder();
        await proveByCode(id, phone);
        const promo = await db
          .insertInto("promotions")
          .values({ merchant_id: MERCHANT, name: "Promo siang", type: "amount", value: 5_000, starts_at: at(-600), ends_at: at(600) })
          .returning("id")
          .executeTakeFirstOrThrow();
        await db.insertInto("order_discounts").values({ order_id: id, name: "Promo siang", amount: 5_000, promotion_id: promo.id }).execute();
        expect(await refusal("POST", `orders/${id}/member-voucher`, { code: voucher.code })).toBe("409:invalid_state:bill_promo");
        expect(await redemptions(id)).toEqual([]);
      },
    },
    {
      row: "R5 an order paid in part, or cancelled: assertChangeable's refusal",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId);
        const part = await newOrder();
        await proveByCode(part, phone);
        await payCash(part, 10_000);
        expect(await refusal("POST", `orders/${part}/member-voucher`, { code: voucher.code })).toMatch(/^409:invalid_state/);
        const cancelled = await newOrder();
        await proveByCode(cancelled, phone, at(1));
        await call("POST", `orders/${cancelled}/cancel`, { reason: "Tamu batal" });
        expect(await refusal("POST", `orders/${cancelled}/member-voucher`, { code: voucher.code })).toMatch(/^409:invalid_state/);
        expect(await redemptions(part)).toEqual([]);
        expect(await redemptions(cancelled)).toEqual([]);
      },
    },
    {
      row: "R6 the same command id again: the stored answer, one hold",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId);
        const id = await newOrder();
        await proveByCode(id, phone);
        const key = randomUUID();
        const first = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code }, { key });
        const again = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code }, { key });
        expect(again.grandTotal).toBe(first.grandTotal);
        expect(await redemptions(id)).toHaveLength(1);
        expect((await db.selectFrom("order_discounts").select("id").where("order_id", "=", id).execute()).length).toBe(1);
      },
    },
    {
      row: "R7 the guest erased after verifying: not_found, and the view is closed",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId);
        const id = await newOrder();
        await proveByCode(id, phone);
        await eraseCustomer(crm, MERCHANT, customerId, null, clock);
        expect(await refusal("POST", `orders/${id}/member-voucher`, { code: voucher.code })).toBe("404:not_found:member_gone");
        expect(await call("GET", `orders/${id}/member`)).toEqual({ verified: false, phone: maskPhone(phone), applied: null });
        expect(await redemptions(id)).toEqual([]);
      },
    },
    {
      row: "R8 a reward bought with points goes on the order; the same key spends once",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const programId = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar 100 poin", pointsCost: 100, perCustomerLimit: 5 });
        const id = await newOrder();
        const view = await proveByCode(id, phone);
        expect(view.member.rewards).toEqual(expect.arrayContaining([{ programId, name: "Tukar 100 poin", pointsCost: 100, affordable: true, usable: true, why: null }]));
        const purchase = randomUUID();
        const key = randomUUID();
        const answer = await call("POST", `orders/${id}/member-reward`, { id: purchase, programId }, { key });
        expect(answer).toMatchObject({ discountTotal: 10_000, grandTotal: 30_000, pointsSpent: 100 });
        expect(await pointsOf(customerId)).toBe(400);
        await call("POST", `orders/${id}/member-reward`, { id: purchase, programId }, { key });
        expect(await pointsOf(customerId)).toBe(400);
        const issued = await db.selectFrom("crm_vouchers").select("status").where("customer_id", "=", customerId).where("reason", "=", "reward").execute();
        expect(issued).toEqual([{ status: "active" }]);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["held"]);
      },
    },
    {
      row: "R9 a reward the order cannot use is refused and spends nothing",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const big = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar minimal 100rb", pointsCost: 100, minSpend: 100_000, perCustomerLimit: 5 });
        const pricey = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar 900 poin", pointsCost: 900, perCustomerLimit: 5 });
        const id = await newOrder();
        await proveByCode(id, phone);
        expect(await refusal("POST", `orders/${id}/member-reward`, { id: randomUUID(), programId: big })).toMatch(/^422:unprocessable:/);
        expect(await refusal("POST", `orders/${id}/member-reward`, { id: randomUUID(), programId: pricey })).toMatch(/^422:unprocessable:/);
        expect(await pointsOf(customerId)).toBe(500);
        expect(await db.selectFrom("crm_vouchers").select("id").where("customer_id", "=", customerId).where("reason", "=", "reward").execute()).toEqual([]);
        expect(await redemptions(id)).toEqual([]);
      },
    },
    {
      row: "R9b a reward tapped on a stamp card is refused with the stamp card's sentence, not 'Poin kurang', and spends nothing",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 0);
        const reward = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar 100 poin", pointsCost: 100, perCustomerLimit: 5 });
        const id = await newOrder();
        await proveByCode(id, phone);
        // An older shell can still send the tap after the programme turned into a stamp card (Hermes on #607).
        await crm.updateTable("crm_programs").set({ mode: "stamps" }).where("merchant_id", "=", MERCHANT).execute();
        let answer;
        try {
          answer = await request("POST", `orders/${id}/member-reward`, { id: randomUUID(), programId: reward });
        } finally {
          // Back to points as stored, so the next rows start where they expect (a mode switch is locked once anyone holds stamps).
          await crm.updateTable("crm_programs").set({ mode: "points" }).where("merchant_id", "=", MERCHANT).execute();
        }
        expect(answer.status).toBe(422);
        expect(answer.json.error).toMatchObject({ message: STAMP_MODE_REFUSAL, details: { reason: "stamp_mode" } });
        expect(answer.json.error.message).not.toMatch(/Poin kurang/);
        expect(await pointsOf(customerId)).toBe(0);
        expect(await redemptions(id)).toEqual([]);
      },
    },
    {
      row: "R10 offline: both commands need a connection",
      run: async () => {
        const id = await newOrder();
        const memberships = await db.selectFrom("counter_sessions").select("membership_id").orderBy("created_at", "desc").limit(1).executeTakeFirstOrThrow();
        const command = (type: string, payload: unknown) => ({ commandId: randomUUID(), type, membershipId: memberships.membership_id, deviceCreatedAt: clock.toISOString(), payload });
        const pushed = await call("POST", "sync/push", {
          commands: [command("order.member_voucher", { orderId: id, code: "ABCDEFGH" }), command("order.member_reward", { orderId: id, id: randomUUID(), programId: randomUUID() })],
        });
        expect(pushed.results.map((r: Loose) => [r.status, r.error?.code])).toEqual([
          ["rejected", "unprocessable"],
          ["rejected", "unprocessable"],
        ]);
      },
    },

    // ---- Removing it again.
    {
      row: "D1 removing a member voucher before any payment: repriced, the hold released, the voucher back with the guest",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const voucher = await personalVoucher(customerId, { name: "Voucher D1" });
        const id = await newOrder();
        await proveByCode(id, phone);
        as = "sari";
        const applied = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        // Budi's voucher on another order is not Sari's to take off: she lacks order.discount.
        as = "owner";
        const budis = await newOrder();
        const second = await personalVoucher(customerId, { name: "Voucher Budi" });
        await proveByCode(budis, phone, at(1));
        const budiApplied = await call("POST", `orders/${budis}/member-voucher`, { code: second.code });
        as = "sari";
        const refused = await request("DELETE", `orders/${budis}/discounts/${budiApplied.discounts[0].id}`);
        expect(`${refused.status}:${refused.json.error.details.reason}`).toBe("403:manager_required");
        // M5: it names who can take it off, not only a manager.
        expect(refused.json.error.message).toBe("Voucher pelanggan ini dipakai oleh kasir Budi. Minta Budi menghapusnya, atau minta manajer.");
        // Her own she can.
        const removed = await call("DELETE", `orders/${id}/discounts/${applied.discounts[0].id}`);
        expect(removed).toMatchObject({ discountTotal: 0, grandTotal: 40_000, discounts: [] });
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["released"]);
        expect(await voucherStatus(voucher.id)).toBe("active");
        as = "owner";
        const view = await call("GET", `orders/${id}/member`);
        expect(view.applied).toBeNull();
        expect(view.member.vouchers.map((v: Loose) => v.code)).toContain(voucher.code);

        // A reward voucher stays with the guest once removed; the points are not given back.
        const programId = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar D1", pointsCost: 100, perCustomerLimit: 5 });
        const rewarded = await call("POST", `orders/${id}/member-reward`, { id: randomUUID(), programId });
        await call("DELETE", `orders/${id}/discounts/${rewarded.discounts[0].id}`);
        const reward = await db.selectFrom("crm_vouchers").select("status").where("customer_id", "=", customerId).where("reason", "=", "reward").executeTakeFirstOrThrow();
        expect(reward.status).toBe("active");
        expect(await pointsOf(customerId)).toBe(400);
      },
    },
    {
      row: "D1b every removal at the till is audited, with the number masked; a refused removal writes nothing",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId, { name: "Voucher D1b" });
        const id = await newOrder();
        await proveByCode(id, phone);
        as = "sari";
        const applied = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        const discountId = applied.discounts[0].id;
        const audits = () => db.selectFrom("settings_audit_log").selectAll().where("table_name", "=", "order_discounts").where("record_id", "=", discountId).execute();
        const events = () => db.selectFrom("counter_member_voucher_events").selectAll().where("order_id", "=", id).orderBy("created_at").orderBy("action").execute();

        // Refused (Sari's voucher is still hers, but the order has a payment): no audit, no event.
        const other = await newOrder();
        await proveByCode(other, phone, at(1));
        const otherApplied = await call("POST", `orders/${other}/member-voucher`, { code: (await personalVoucher(customerId)).code }, { now: at(1) });
        await payCash(other, 10_000);
        expect(await refusal("DELETE", `orders/${other}/discounts/${otherApplied.discounts[0].id}`)).toMatch(/^409:invalid_state/);
        expect(await db.selectFrom("counter_member_voucher_events").select("action").where("order_id", "=", other).execute()).toEqual([{ action: "applied" }]);
        expect(await db.selectFrom("settings_audit_log").select("id").where("record_id", "=", otherApplied.discounts[0].id).execute()).toEqual([]);

        expect(await audits()).toEqual([]);
        await call("DELETE", `orders/${id}/discounts/${discountId}`);
        const sari = await db.selectFrom("memberships as m").innerJoin("users as u", "u.id", "m.user_id").select("m.id").where("u.email", "=", "sari@pelanggan.test").executeTakeFirstOrThrow();
        const [audit] = await audits();
        expect(audit).toMatchObject({ merchant_id: MERCHANT, store_id: STORE, changed_by: sari.id, changed_via: "system" });
        expect(audit.device_id).not.toBeNull();
        expect(audit.old_value).toMatchObject({ orderId: id, name: "Voucher D1b", amount: 10_000, phone: maskPhone(phone) });
        expect(audit.new_value).toEqual({ reason: "member_voucher_removed", orderId: id });
        noLeak(audit, phone, customerId);
        const log = await events();
        expect(log.map((e) => [e.action, e.discount_id, Number(e.amount), e.phone_masked, e.membership_id])).toEqual([
          ["applied", discountId, 10_000, maskPhone(phone), sari.id],
          ["removed", discountId, 10_000, maskPhone(phone), sari.id],
        ]);
        expect(log.every((e) => e.customer_id === customerId && e.shift_id !== null)).toBe(true);
        noLeak(log.map((e) => ({ ...e, customer_id: null })), phone);
      },
    },
    {
      row: "D2 after a payment, or a guest's own voucher: removing is refused",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId);
        const id = await newOrder();
        await proveByCode(id, phone);
        const applied = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        await payCash(id, 10_000);
        expect(await refusal("DELETE", `orders/${id}/discounts/${applied.discounts[0].id}`)).toMatch(/^409:invalid_state/);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["held"]);

        // The guest's own voucher from Servana Order carries no cashier.
        const own = await personalVoucher(customerId, { name: "Voucher tamu" });
        const guest = await newOrder();
        await proveByCode(guest, phone, at(1));
        const ownApplied = await call("POST", `orders/${guest}/member-voucher`, { code: own.code });
        await db.updateTable("order_discounts").set({ applied_by: null }).where("order_id", "=", guest).execute();
        expect(await refusal("DELETE", `orders/${guest}/discounts/${ownApplied.discounts[0].id}`)).toBe("409:invalid_state:member_voucher_locked");
        expect((await call("GET", `orders/${guest}/member`)).applied).toMatchObject({ removable: false });
        expect((await redemptions(guest)).map((r) => r.status)).toEqual(["held"]);
      },
    },

    {
      row: "D3 Hermes 3: `removable` follows the order: false once a payment is on it or it is cancelled",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-voucher`, { code: (await personalVoucher(customerId)).code });
        expect((await call("GET", `orders/${id}/member`)).applied.removable).toBe(true);
        await payCash(id, 10_000);
        expect((await call("GET", `orders/${id}/member`)).applied.removable).toBe(false);
        const cancelled = await newOrder();
        await proveByCode(cancelled, phone, at(1));
        await call("POST", `orders/${cancelled}/member-voucher`, { code: (await personalVoucher(customerId)).code }, { now: at(1) });
        await db.updateTable("orders").set({ status: "cancelled" }).where("id", "=", cancelled).execute();
        expect((await call("GET", `orders/${cancelled}/member`, undefined, { now: at(1) })).applied.removable).toBe(false);
      },
    },
    {
      row: "M3 paying from Pesanan with no live proof: the view names the order's number (masked) and the voucher on it",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = await newOrder();
        await proveByCode(id, phone);
        const applied = await call("POST", `orders/${id}/member-voucher`, { code: (await personalVoucher(customerId, { name: "Voucher M3" })).code });
        const later = await call("GET", `orders/${id}/member`, undefined, { now: at(PROOF_MINUTES + 1) });
        expect(later).toEqual({ verified: false, phone: maskPhone(phone), applied: { discountId: applied.discounts[0].id, orderId: id, name: "Voucher M3", amount: 10_000, removable: true } });
        noLeak(later, phone, customerId);
        // #606: the order view carries the number masked, for the receipt after paying from Pesanan.
        const view = await call("GET", `orders/${id}`);
        expect(view.customerPhoneMasked).toBe(maskPhone(phone));
        noLeak(view, phone);
      },
    },
    {
      row: "M5 a voucher or reward the order does not take: usable false with the reason in the cashier's words, and Pakai refused the same",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const fits = await personalVoucher(customerId, { name: "Voucher pas" });
        const minSpend = await personalVoucher(customerId, { name: "Voucher minimal", minSpend: 50_000 });
        const croissant = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Croissant Uji", base_price: 25_000 }).returning("id").executeTakeFirstOrThrow()).id;
        const free = await personalVoucher(customerId, { name: "Gratis croissant", discountType: "free_dish", value: 0, freeDishId: croissant });
        const reward = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar croissant", discountType: "free_dish", value: 0, freeDishId: croissant, pointsCost: 100, perCustomerLimit: 5 });
        const pricey = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar 900", pointsCost: 900, perCustomerLimit: 5 });
        const id = await newOrder();
        const view = await proveByCode(id, phone);
        const voucher = (code: string) => view.member.vouchers.find((v: Loose) => v.code === code);
        const rewardOf = (programId: string) => view.member.rewards.find((r: Loose) => r.programId === programId);
        expect(voucher(fits.code)).toMatchObject({ usable: true, why: null });
        expect(voucher(minSpend.code)).toMatchObject({ usable: false, why: "Minimal belanja Rp50.000 untuk voucher ini. Pesanan ini Rp40.000." });
        expect(voucher(free.code)).toMatchObject({ usable: false, why: "Menu yang digratiskan voucher ini belum ada di pesanan. Tambahkan menunya ke pesanan dulu." });
        expect(rewardOf(reward)).toMatchObject({ affordable: true, usable: false, why: "Menu yang digratiskan hadiah ini belum ada di pesanan. Tambahkan menunya ke pesanan dulu." });
        expect(rewardOf(pricey)).toMatchObject({ affordable: false, usable: false, why: "Poin kurang: perlu 900 poin." });
        // The server refuses the tap the same way, in the cashier's words, never the guest's ("keranjang", "Masuk").
        for (const [code, text] of [
          [minSpend.code, "Minimal belanja Rp50.000 untuk voucher ini. Pesanan ini Rp40.000."],
          [free.code, "Tambahkan menunya ke pesanan dulu."],
        ] as const) {
          const refused = await request("POST", `orders/${id}/member-voucher`, { code });
          expect(refused.status).toBe(422);
          expect(refused.json.error.message).toContain(text);
          expect(refused.json.error.message).not.toMatch(/keranjang|Masuk dengan/);
        }
        const notOwner = await request("POST", `orders/${id}/member-voucher`, { code: (await personalVoucher(await member(nextPhone()))).code });
        expect(notOwner.json.error).toMatchObject({ message: "Voucher ini milik pelanggan lain, bukan nomor yang terverifikasi di pesanan ini.", details: { reason: "not_owner" } });
        expect(await redemptions(id)).toEqual([]);
        expect(await pointsOf(customerId)).toBe(500);
      },
    },
    {
      row: "M5b a bill promo on the order: every voucher and reward usable false with the tap's own sentence, and the taps refuse it",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const voucher = await personalVoucher(customerId, { name: "Voucher promo" });
        const reward = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar promo", pointsCost: 100, perCustomerLimit: 5 });
        const id = await newOrder();
        const promo = await db
          .insertInto("promotions")
          .values({ merchant_id: MERCHANT, name: "Promo sore", type: "amount", value: 5_000, starts_at: at(-600), ends_at: at(600) })
          .returning("id")
          .executeTakeFirstOrThrow();
        await db.insertInto("order_discounts").values({ order_id: id, name: "Promo sore", amount: 5_000, promotion_id: promo.id }).execute();
        const view = await proveByCode(id, phone);
        const why = "Pesanan ini sudah memakai promo. Voucher pelanggan tidak bisa digabung dengan promo.";
        expect(view.member.vouchers.find((v: Loose) => v.code === voucher.code)).toMatchObject({ usable: false, why });
        expect(view.member.rewards.find((r: Loose) => r.programId === reward)).toMatchObject({ affordable: true, usable: false, why });
        for (const [route, body] of [
          ["member-voucher", { code: voucher.code }],
          ["member-reward", { id: randomUUID(), programId: reward }],
        ] as const) {
          const refused = await request("POST", `orders/${id}/${route}`, body);
          expect(refused.status).toBe(409);
          expect(refused.json.error).toMatchObject({ message: why, details: { reason: "bill_promo" } });
        }
        expect(await redemptions(id)).toEqual([]);
        expect(await pointsOf(customerId)).toBe(500);
      },
    },
    {
      row: "M5c a member voucher already on the order: the others usable false with the tap's own sentence, and the taps refuse it",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const first = await personalVoucher(customerId, { name: "Voucher pertama" });
        const second = await personalVoucher(customerId, { name: "Voucher kedua" });
        const reward = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar kedua", pointsCost: 100, perCustomerLimit: 5 });
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-voucher`, { code: first.code });
        const view = await call("GET", `orders/${id}/member`);
        const why = ONE_VOUCHER_REFUSAL;
        expect(view.member.vouchers.find((v: Loose) => v.code === second.code)).toMatchObject({ usable: false, why });
        expect(view.member.rewards.find((r: Loose) => r.programId === reward)).toMatchObject({ affordable: true, usable: false, why });
        for (const [route, body] of [
          ["member-voucher", { code: second.code }],
          ["member-reward", { id: randomUUID(), programId: reward }],
        ] as const) {
          const refused = await request("POST", `orders/${id}/${route}`, body);
          expect(refused.status).toBe(409);
          expect(refused.json.error).toMatchObject({ message: why, details: { reason: "one_voucher" } });
        }
        expect((await redemptions(id)).map((r) => r.voucher_id)).toEqual([first.id]);
        expect(await pointsOf(customerId)).toBe(500);
      },
    },
    {
      row: "M5d a reward above the member's level: not offered, and Tukar refuses it in the cashier's words before any points move",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const reward = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar level", pointsCost: 100, perCustomerLimit: 5, minTierRank: 1 });
        const id = await newOrder();
        const view = await proveByCode(id, phone);
        const why = "Voucher ini untuk level pelanggan yang lebih tinggi.";
        expect(view.member.rewards.find((r: Loose) => r.programId === reward)).toBeUndefined();
        const refused = await request("POST", `orders/${id}/member-reward`, { id: randomUUID(), programId: reward });
        expect(refused.status).toBe(422);
        expect(refused.json.error).toMatchObject({ message: why, details: { reason: "tier_too_low" } });
        expect(await pointsOf(customerId)).toBe(500);
      },
    },
    {
      row: "D4 Hermes on #607: `removable` false while the guest pays online, as DELETE refuses; true once that payment is past its time, as DELETE then goes ahead",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = await newOrder();
        await proveByCode(id, phone);
        const applied = await call("POST", `orders/${id}/member-voucher`, { code: (await personalVoucher(customerId)).code });
        const expiresAt = at(5);
        await gatewayPayment({ order_id: id }, expiresAt, null);
        expect((await call("GET", `orders/${id}/member`)).applied.removable).toBe(false);
        expect(await refusal("DELETE", `orders/${id}/discounts/${applied.discounts[0].id}`)).toBe("409:invalid_state:online_payment_open");
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["held"]);
        const later = { now: new Date(expiresAt.getTime() + EXPIRY_GRACE_MS + 60_000) };
        expect((await call("GET", `orders/${id}/member`, undefined, later)).applied.removable).toBe(true);
        await call("DELETE", `orders/${id}/discounts/${applied.discounts[0].id}`, undefined, later);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["released"]);
      },
    },
    {
      row: "D5 Hermes on #607: `removable` false while a counter QRIS is open for the order or its table bill, as DELETE refuses",
      run: async () => {
        const table = await db.selectFrom("dining_tables").select("id").where("store_id", "=", STORE).executeTakeFirstOrThrow();
        for (const on of ["order", "table bill"] as const) {
          const phone = nextPhone();
          const customerId = await member(phone);
          const id = await newOrder();
          await proveByCode(id, phone);
          const applied = await call("POST", `orders/${id}/member-voucher`, { code: (await personalVoucher(customerId)).code });
          let target: { order_id: string } | { table_session_id: string } = { order_id: id };
          if (on === "table bill") {
            const session = await db.insertInto("table_sessions").values({ store_id: STORE, table_id: table.id }).returning("id").executeTakeFirstOrThrow();
            await db.updateTable("orders").set({ table_session_id: session.id }).where("id", "=", id).execute();
            target = { table_session_id: session.id };
          }
          const qris = await gatewayPayment(target, at(10), deviceId);
          expect((await call("GET", `orders/${id}/member`)).applied.removable, on).toBe(false);
          expect(await refusal("DELETE", `orders/${id}/discounts/${applied.discounts[0].id}`), on).toBe("409:invalid_state:counter_qris_open");
          expect((await redemptions(id)).map((r) => r.status), on).toEqual(["held"]);
          await db.updateTable("payments").set({ status: "cancelled" }).where("id", "=", qris).execute();
          expect((await call("GET", `orders/${id}/member`)).applied.removable, on).toBe(true);
        }
      },
    },
    {
      row: "H1 abandoned past the payment timeout plus a business day: the CRM tick releases the hold, the voucher is offered again",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId, { name: "Voucher H1" });
        const abandoned = await newOrder();
        await proveByCode(abandoned, phone);
        await call("POST", `orders/${abandoned}/member-voucher`, { code: voucher.code });
        const until = await holdUntil(clock);
        await releaseExpiredVoucherHolds(crm, new Date(until.getTime() - 1));
        expect((await redemptions(abandoned)).map((r) => r.status)).toEqual(["held"]);
        await releaseExpiredVoucherHolds(crm, new Date(until.getTime() + 1));
        expect((await redemptions(abandoned)).map((r) => r.status)).toEqual(["released"]);
        const next = await newOrder();
        const view = await proveByCode(next, phone, at(1));
        expect(view.member.vouchers.map((v: Loose) => v.code)).toContain(voucher.code);
        // The released discount can still come off the abandoned order; the voucher is already back.
        const discountId = (await db.selectFrom("order_discounts").select("id").where("order_id", "=", abandoned).executeTakeFirstOrThrow()).id;
        await call("DELETE", `orders/${abandoned}/discounts/${discountId}`);
        expect((await order(abandoned)).discount_total).toBe("0");
        expect((await db.selectFrom("counter_member_voucher_events").select("action").where("order_id", "=", abandoned).orderBy("seq").execute()).map((e) => e.action)).toEqual(["applied", "removed"]);
      },
    },
    {
      row: "H1b late payment after the release, the voucher used meanwhile: commitOrderVouchers flags the double use, nobody pays again",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId, { name: "Voucher H1b" });
        const abandoned = await newOrder();
        await proveByCode(abandoned, phone);
        await call("POST", `orders/${abandoned}/member-voucher`, { code: voucher.code });
        await releaseExpiredVoucherHolds(crm, new Date((await holdUntil(clock)).getTime() + 1));
        const next = await newOrder();
        await proveByCode(next, phone, at(1));
        await call("POST", `orders/${next}/member-voucher`, { code: voucher.code }, { now: at(1) });
        await payCash(next, 30_000);
        await payCash(abandoned, 30_000);
        const flagged = await db.selectFrom("order_discounts").select("double_used_at").where("order_id", "=", abandoned).executeTakeFirstOrThrow();
        expect(flagged.double_used_at).not.toBeNull();
        expect((await order(abandoned)).grand_total).toBe("30000");
        expect(await voucherStatus(voucher.id)).toBe("used");
      },
    },
    {
      row: "H1c a reward on an abandoned order: released like a voucher; the guest keeps the reward voucher, the points stay spent (as on removal)",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone, 500);
        const programId = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Tukar H1c", pointsCost: 100, perCustomerLimit: 5 });
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-reward`, { id: randomUUID(), programId });
        await releaseExpiredVoucherHolds(crm, new Date((await holdUntil(clock)).getTime() + 1));
        const reward = await db.selectFrom("crm_vouchers").select(["status", "code"]).where("customer_id", "=", customerId).where("reason", "=", "reward").executeTakeFirstOrThrow();
        expect(reward.status).toBe("active");
        expect(await pointsOf(customerId)).toBe(400);
        const view = await proveByCode(await newOrder(), phone, at(1));
        expect(view.member.vouchers.map((v: Loose) => v.code)).toContain(reward.code);
      },
    },
    {
      row: "H4 the CRM tick deletes member proofs a day past their expiry",
      run: async () => {
        const phone = nextPhone();
        await member(phone);
        const id = await newOrder();
        await proveByCode(id, phone);
        const [proof] = await proofs(id);
        const day = 24 * 3_600_000;
        await purgeMemberProofs(db, new Date(proof.expires_at.getTime() + day - 1));
        expect(await proofs(id)).toHaveLength(1);
        const tick = await runCrmTick(db, new Date(proof.expires_at.getTime() + day + 1));
        expect(tick.memberProofsPurged).toBeGreaterThanOrEqual(1);
        expect(await proofs(id)).toEqual([]);
      },
    },

    // ---- QA C1 on #607: the CRM relay runs every minute and must not read `pay_at_counter` as paid.
    {
      row: "C1 a CRM tick between Pakai and Hapus: the hold stays held, `removable` true, and Hapus gives the voucher back",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId, { name: "Voucher C1" });
        const id = await newOrder();
        await proveByCode(id, phone);
        const applied = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        expect((await runCrmTick(db, clock)).relay.failed).toBe(0);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["held"]);
        expect(await voucherStatus(voucher.id)).toBe("active");
        expect((await call("GET", `orders/${id}/member`)).applied.removable).toBe(true);
        await call("DELETE", `orders/${id}/discounts/${applied.discounts[0].id}`);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["released"]);
        expect(await voucherStatus(voucher.id)).toBe("active");
      },
    },
    {
      row: "C1b a CRM tick, then the hold's expiry: the tick releases it and the voucher is offered again",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId, { name: "Voucher C1b" });
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        const until = await holdUntil(clock);
        await runCrmTick(db, clock);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["held"]);
        await runCrmTick(db, new Date(until.getTime() + 1));
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["released"]);
        expect(await voucherStatus(voucher.id)).toBe("active");
      },
    },
    {
      row: "C1c a CRM tick, then paid at the counter: committed, and the next tick keeps it so",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId, { name: "Voucher C1c" });
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        await runCrmTick(db, clock);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["held"]);
        await payCash(id, 30_000);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["committed"]);
        await runCrmTick(db, clock);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["committed"]);
        expect(await voucherStatus(voucher.id)).toBe("used");
        expect((await call("GET", `orders/${id}/member`)).applied.removable).toBe(false);
      },
    },
    {
      row: "C1d no points before payment: a CRM tick on an unpaid order with the member's number earns nothing",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = await newOrder();
        await proveByCode(id, phone);
        await runCrmTick(db, clock);
        expect(await pointsOf(customerId)).toBe(0);
        const relayed = await db.selectFrom("crm_orders").select("points_earned").where("source_order_id", "=", id).executeTakeFirst();
        expect(relayed?.points_earned ?? 0).toBe(0);
      },
    },
    {
      row: "C1e a voucher that covers the whole bill: paid in full at Rp0, committed at once, and not `removable`, as DELETE answers",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId, { name: "Voucher semua", value: 100_000 });
        const id = await newOrder();
        await proveByCode(id, phone);
        const applied = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        expect(applied.grandTotal).toBe(0);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["committed"]);
        expect((await call("GET", `orders/${id}/member`)).applied.removable).toBe(false);
        expect(await refusal("DELETE", `orders/${id}/discounts/${applied.discounts[0].id}`)).toBe("409:invalid_state:member_voucher_locked");
      },
    },

    // ---- #608: "Cari" keeps the number on the order with no proof; it earns after payment, never spends.
    {
      row: "N1 a looked-up member's number kept on the order with no proof: the receipt sees it, points come after payment",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = await newOrder();
        const kept = await call("POST", `orders/${id}/customer-phone`, { phone: localForm(phone) });
        expect(kept).toEqual({ orderId: id, phone: maskPhone(phone) });
        expect((await order(id)).customer_phone).toBe(phone);
        // Nothing proved: the member's points and vouchers stay hidden, and nothing can be spent.
        expect(await call("GET", `orders/${id}/member`)).toEqual({ verified: false, phone: maskPhone(phone), applied: null });
        expect(await refusal("POST", `orders/${id}/member-voucher`, { code: (await personalVoucher(customerId)).code })).toBe("403:forbidden:verification_required");
        expect((await call("GET", `orders/${id}`)).customerPhoneMasked).toBe(maskPhone(phone));
        // The CRM relay runs before and after the payment, as every minute in production.
        await runCrmTick(db, clock);
        expect(await pointsOf(customerId)).toBe(0);
        await serveAndPay(id, 40_000);
        await runCrmTick(db, clock);
        expect(await pointsOf(customerId)).toBe(4);
        // Earned: another number cannot take the order's points afterwards.
        const other = nextPhone();
        const otherId = await member(other);
        expect(await refusal("POST", `orders/${id}/customer-phone`, { phone: other })).toBe("409:invalid_state");
        await runCrmTick(db, clock);
        expect([await pointsOf(customerId), await pointsOf(otherId)]).toEqual([4, 0]);
      },
    },
    {
      row: "N2 a stamp card: the looked-up number collects the order's stamp after payment",
      run: async () => {
        // Studio refuses switching a merchant whose guests hold points (ADR-075); the row sets the mode
        // directly and puts it back, so the rest of the table keeps its points.
        await db.updateTable("crm_programs").set({ mode: "stamps" }).where("merchant_id", "=", MERCHANT).execute();
        try {
          const phone = nextPhone();
          const customerId = await member(phone);
          const id = await newOrder();
          await call("POST", `orders/${id}/customer-phone`, { phone });
          await serveAndPay(id, 40_000);
          await runCrmTick(db, clock);
          expect(await pointsOf(customerId)).toBe(1);
        } finally {
          await db.updateTable("crm_programs").set({ mode: "points" }).where("merchant_id", "=", MERCHANT).execute();
        }
      },
    },
    {
      row: "N3 a number with no member yet: kept, and it becomes a member with the order's points after payment",
      run: async () => {
        const phone = nextPhone();
        const id = await newOrder();
        await call("POST", `orders/${id}/customer-phone`, { phone });
        await serveAndPay(id, 40_000);
        await runCrmTick(db, clock);
        const customerId = await memberIdForPhone(crm, MERCHANT, phone);
        expect(customerId).toBeTruthy();
        expect(await pointsOf(customerId!)).toBe(4);
      },
    },
    {
      row: "N4 the cart's number (a sheet that makes the order with the looked-up number): points after payment",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = randomUUID();
        await call("POST", "orders", { id, channel: "takeaway", printKitchen: false, customerPhone: phone, items: [{ id: randomUUID(), dishId: kopi, qty: 2 }] });
        await serveAndPay(id, 40_000);
        await runCrmTick(db, clock);
        expect(await pointsOf(customerId)).toBe(4);
      },
    },
    {
      row: "N5 a number proved at the till is not replaced by Cari (QA M1 on #610); the same number again changes nothing",
      run: async () => {
        const first = nextPhone();
        await member(first);
        const second = nextPhone();
        const id = await newOrder();
        await proveByCode(id, first);
        expect(await proofs(id)).toHaveLength(1);
        await call("POST", `orders/${id}/customer-phone`, { phone: first });
        expect(await proofs(id)).toHaveLength(1);
        expect(await refusal("POST", `orders/${id}/customer-phone`, { phone: second, replace: true })).toBe("409:invalid_state:proven_number");
        expect((await order(id)).customer_phone).toBe(first);
        expect(await proofs(id)).toHaveLength(1);
      },
    },
    {
      row: "N6 a member voucher on the order: another number refused (one_voucher), the voucher owner's number accepted",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-voucher`, { code: (await personalVoucher(customerId)).code });
        expect(await refusal("POST", `orders/${id}/customer-phone`, { phone: nextPhone() })).toBe("409:invalid_state:one_voucher");
        expect((await order(id)).customer_phone).toBe(phone);
        expect(await refusal("POST", `orders/${id}/customer-phone`, { phone })).toBe("ok");
      },
    },
    {
      row: "N7 refused: a cancelled order, a test order, another store's order, an unknown order, a wrong number, offline",
      run: async () => {
        const phone = nextPhone();
        const cancelled = await newOrder();
        await call("POST", `orders/${cancelled}/cancel`, { reason: "Tamu batal" });
        expect(await refusal("POST", `orders/${cancelled}/customer-phone`, { phone })).toBe("409:invalid_state");
        // A test order from Studio's "Coba" (ADR-058), priced as the guest page prices it now.
        const pass = await createTestPass(db, { merchantId: MERCHANT, storeId: STORE, membershipId: null }, clock);
        const cart = { channel: "takeaway" as const, items: [{ dishId: kopi, qty: 1, note: null, options: [] }] };
        const quoted = await quoteGuestOrder(db, "nostro-cafe", TAKEAWAY, cart as never, clock, null, pass.token);
        const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), ...cart, customerName: "Uji", expectedGrandTotal: quoted.grandTotal });
        const test = (await placeGuestOrder(db, "nostro-cafe", TAKEAWAY, input, clock, { testToken: pass.token })).order.id;
        expect(await refusal("POST", `orders/${test}/customer-phone`, { phone })).toBe("409:invalid_state:test_order");
        const elsewhere = await newOrder();
        await db.updateTable("orders").set({ store_id: otherStore }).where("id", "=", elsewhere).execute();
        expect(await refusal("POST", `orders/${elsewhere}/customer-phone`, { phone })).toBe("404:not_found");
        expect(await refusal("POST", `orders/${randomUUID()}/customer-phone`, { phone })).toBe("404:not_found");
        expect(await refusal("POST", `orders/${await newOrder()}/customer-phone`, { phone: "12" })).toMatch(/^400:invalid_input/);
        for (const id of [cancelled, test, elsewhere]) expect((await order(id)).customer_phone).toBeNull();
        const memberships = await db.selectFrom("counter_sessions").select("membership_id").orderBy("created_at", "desc").limit(1).executeTakeFirstOrThrow();
        const open = await newOrder();
        const pushed = await call("POST", "sync/push", {
          commands: [{ commandId: randomUUID(), type: "order.customer_phone", membershipId: memberships.membership_id, deviceCreatedAt: clock.toISOString(), payload: { orderId: open, phone } }],
        });
        expect(pushed.results.map((r: Loose) => [r.status, r.error?.code])).toEqual([["rejected", "unprocessable"]]);
        expect((await order(open)).customer_phone).toBeNull();
      },
    },
    {
      row: "N8 the same command id again changes nothing: one answer, no second change",
      run: async () => {
        const first = nextPhone();
        const second = nextPhone();
        const id = await newOrder();
        const key = randomUUID();
        const a = await call("POST", `orders/${id}/customer-phone`, { phone: first }, { key });
        await call("POST", `orders/${id}/customer-phone`, { phone: second, replace: true });
        const b = await call("POST", `orders/${id}/customer-phone`, { phone: first }, { key });
        expect(b).toEqual(a);
        expect((await order(id)).customer_phone).toBe(second);
      },
    },

    // ---- QA M1, m1, m2 on #610 (PM defaults): a proven number stays; an unproven one is replaced only
    // after a confirm; every replacement is an event and an audit row; WhatsApp from earning goes only to
    // a proven number. The relay is the real CRM tick.
    {
      row: "Q1 A011: a web guest logged in with a code; Cari another number is refused, the guest earns, the typed number gets nothing",
      run: async () => {
        const guest = nextPhone();
        const guestId = await member(guest);
        const typed = nextPhone();
        const typedId = await member(typed);
        const id = await webOrder({ proven: guest });
        expect(await originOf(id)).toEqual({ customer_phone: guest, customer_phone_origin: "guest_proven" });
        for (const replace of [false, true]) {
          expect(await refusal("POST", `orders/${id}/customer-phone`, { phone: localForm(typed), replace })).toBe("409:invalid_state:proven_number");
        }
        expect((await order(id)).customer_phone).toBe(guest);
        expect(await numberEvents(id)).toEqual([]);
        await serveAndPay(id, Number((await order(id)).grand_total));
        await runCrmTick(db, clock);
        expect([await pointsOf(guestId) > 0, await pointsOf(typedId)]).toEqual([true, 0]);
        expect(await messagesTo(typed)).toEqual([]);
      },
    },
    {
      row: "Q2 a proof of the new number replaces a proven one: an event and an audit row with both numbers masked",
      run: async () => {
        const guest = nextPhone();
        await member(guest);
        const other = nextPhone();
        await member(other);
        const id = await webOrder({ proven: guest });
        await proveByCode(id, other);
        expect(await originOf(id)).toEqual({ customer_phone: other, customer_phone_origin: "counter_proven" });
        expect(await numberEvents(id)).toEqual([{ source: "proof", phone_masked: maskPhone(other), previous_phone_masked: maskPhone(guest) }]);
        expect(await audits(id)).toEqual([{ old: { customerPhone: maskPhone(guest) }, new: { customerPhone: maskPhone(other), reason: "customer_phone_replaced", via: "proof" } }]);
      },
    },
    ...(
      [
        { origin: "cashier", make: async (phone: string) => cartOrder(phone) },
        { origin: "guest_typed", make: async (phone: string) => webOrder({ typed: phone }) },
      ] as const
    ).map(({ origin, make }) => ({
      row: `Q3 an unproven number (${origin}): Cari another asks first (replace_confirm, nothing changes); with the confirm it is replaced, an event and an audit row`,
      run: async () => {
        const first = nextPhone();
        const second = nextPhone();
        const id = await make(first);
        expect(await originOf(id)).toEqual({ customer_phone: first, customer_phone_origin: origin });
        const asked = await request("POST", `orders/${id}/customer-phone`, { phone: second });
        expect([asked.status, asked.json.error?.details]).toEqual([409, { reason: "replace_confirm", current: maskPhone(first) }]);
        noLeak(asked.json, first);
        expect((await order(id)).customer_phone).toBe(first);
        expect(await call("POST", `orders/${id}/customer-phone`, { phone: second, replace: true })).toEqual({ orderId: id, phone: maskPhone(second) });
        expect(await originOf(id)).toEqual({ customer_phone: second, customer_phone_origin: "cashier" });
        expect((await numberEvents(id)).at(-1)).toEqual({ source: "lookup", phone_masked: maskPhone(second), previous_phone_masked: maskPhone(first) });
        expect(await audits(id)).toEqual([{ old: { customerPhone: maskPhone(first) }, new: { customerPhone: maskPhone(second), reason: "customer_phone_replaced", via: "lookup" } }]);
      },
    })),
    {
      row: "Q3b no number on the order yet: Cari needs no confirm and writes no audit row",
      run: async () => {
        const phone = nextPhone();
        const id = await newOrder();
        await call("POST", `orders/${id}/customer-phone`, { phone });
        expect(await originOf(id)).toEqual({ customer_phone: phone, customer_phone_origin: "cashier" });
        expect(await numberEvents(id)).toEqual([{ source: "lookup", phone_masked: maskPhone(phone), previous_phone_masked: null }]);
        expect(await audits(id)).toEqual([]);
      },
    },
    {
      row: "Q4 WhatsApp from earning: a number only the cashier typed earns but gets no thank-you; one proved at the till or on the web gets it",
      run: async () => {
        const c = crmDb(db);
        const templateId = await saveTemplate(c, MERCHANT, null, { name: "Terima kasih Q4", channel: "whatsapp", purpose: "transactional", subject: null, body: "Terima kasih {{nama}}", providerTemplateName: null });
        const welcome = await saveAutomation(c, MERCHANT, null, { name: "Terima kasih Q4", trigger: "first_order", days: 0, templateId, voucherProgramId: null, cooldownDays: 0, isActive: true });
        try {
          // Members with no order yet, so each order is their first.
          const typed = nextPhone();
          const typedId = await member(typed);
          const proven = nextPhone();
          const provenId = await member(proven);
          const typedOrder = await newOrder();
          await call("POST", `orders/${typedOrder}/customer-phone`, { phone: typed });
          const provenOrder = await newOrder();
          await proveByCode(provenOrder, proven);
          // A brand-new number logged in on the web: the relay makes its member a proven one.
          const web = nextPhone();
          const webOrderId = await webOrder({ proven: web });
          for (const id of [typedOrder, provenOrder]) await serveAndPay(id, 40_000);
          await serveAndPay(webOrderId, Number((await order(webOrderId)).grand_total));
          await runCrmTick(db, clock);
          const webId = (await memberIdForPhone(c, MERCHANT, web))!;
          expect([await pointsOf(typedId), await pointsOf(provenId), (await pointsOf(webId)) > 0]).toEqual([4, 4, true]);
          const sent = await db.selectFrom("crm_messages").select("customer_id").where("automation_id", "=", welcome).execute();
          expect(sent.map((m) => m.customer_id).sort()).toEqual([provenId, webId].sort());
        } finally {
          await db.updateTable("crm_automations").set({ is_active: false }).where("id", "=", welcome).execute();
        }
      },
    },
    {
      row: "Q4b \"Nomor lain\" for the struk: a proven number stays the order's (the struk still goes); a typed one is replaced, an event and an audit row",
      run: async () => {
        const guest = nextPhone();
        await member(guest);
        const proven = await webOrder({ proven: guest });
        const typedFirst = nextPhone();
        const typed = await cartOrder(typedFirst);
        await serveAndPay(proven, Number((await order(proven)).grand_total));
        // Paid but still in the kitchen: not completed, so its typed number is not locked yet.
        await payCash(typed, 40_000);
        const other = nextPhone();
        for (const id of [proven, typed]) await call("POST", `orders/${id}/receipt`, { phone: localForm(other) });
        expect(await originOf(proven)).toEqual({ customer_phone: guest, customer_phone_origin: "guest_proven" });
        expect(await audits(proven)).toEqual([]);
        expect(await originOf(typed)).toEqual({ customer_phone: other, customer_phone_origin: "cashier" });
        expect((await numberEvents(typed)).at(-1)).toEqual({ source: "receipt", phone_masked: maskPhone(other), previous_phone_masked: maskPhone(typedFirst) });
        expect(await audits(typed)).toHaveLength(1);
      },
    },
    {
      row: "Q4c \"Nomor lain\" on a completed order: its number stays (points earned) and the answer says so; an order with no number still takes its first",
      run: async () => {
        const first = nextPhone();
        const earned = await member(first);
        const done = await cartOrder(first);
        await serveAndPay(done, 40_000);
        const other = nextPhone();
        const kept = await call("POST", `orders/${done}/receipt`, { phone: localForm(other) });
        expect(kept).toMatchObject({ phone: other, numberKept: true });
        expect((await order(done)).customer_phone).toBe(first);
        expect(await audits(done)).toEqual([]);
        await runCrmTick(db, clock);
        expect(await pointsOf(earned)).toBe(4);
        // No number yet: the first one is the cashier's to give, as the Lunas field always did.
        const bare = await newOrder();
        await serveAndPay(bare, 40_000);
        const answer = await call("POST", `orders/${bare}/receipt`, { phone: localForm(other) });
        expect(answer.numberKept).toBeUndefined();
        expect((await order(bare)).customer_phone).toBe(other);
        expect((await numberEvents(bare)).at(-1)).toEqual({ source: "receipt", phone_masked: maskPhone(other), previous_phone_masked: null });
      },
    },
    {
      row: "G1 origin to verified to the first-order WhatsApp, through the real snapshot: a number proved at the till is verified and thanked; the same kind of member with a cashier-typed number (consent given) gets nothing",
      run: async () => {
        const c = crmDb(db);
        const templateId = await saveTemplate(c, MERCHANT, null, { name: "Terima kasih G1", channel: "whatsapp", purpose: "transactional", subject: null, body: "Terima kasih {{nama}}", providerTemplateName: null });
        const welcome = await saveAutomation(c, MERCHANT, null, { name: "Terima kasih G1", trigger: "first_order", days: 0, templateId, voucherProgramId: null, cooldownDays: 0, isActive: true });
        try {
          const provenPhone = nextPhone();
          const provenId = await member(provenPhone);
          const typedPhone = nextPhone();
          const typedId = await member(typedPhone);
          await recordConsent(c, MERCHANT, typedId, "whatsapp", true, "checkout", null, at(0));
          const provenOrder = await newOrder();
          await proveByCode(provenOrder, provenPhone);
          const typedOrder = await newOrder();
          await call("POST", `orders/${typedOrder}/customer-phone`, { phone: typedPhone });
          expect([(await originOf(provenOrder)).customer_phone_origin, (await originOf(typedOrder)).customer_phone_origin]).toEqual(["counter_proven", "cashier"]);
          // The code flow verifies the identity itself; undo it, so only the relay's mapping of the origin can.
          await db.updateTable("crm_identities").set({ verified_at: null }).where("merchant_id", "=", MERCHANT).where("customer_id", "=", provenId).execute();
          for (const id of [provenOrder, typedOrder]) await serveAndPay(id, 40_000);
          const proven = await buildOrderSnapshot(db, provenOrder);
          const typed = await buildOrderSnapshot(db, typedOrder);
          expect([proven?.identifiedBy, proven?.contact?.phone]).toEqual(["phone_otp", provenPhone]);
          expect([typed?.identifiedBy, typed?.contact?.phone]).toEqual(["staff", typedPhone]);
          const verifiedAt = async (customerId: string) =>
            (await db.selectFrom("crm_identities").select("verified_at").where("merchant_id", "=", MERCHANT).where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow()).verified_at;
          expect(await verifiedAt(provenId)).toBeNull();
          await runCrmTick(db, clock);
          expect(await verifiedAt(provenId)).not.toBeNull();
          expect(await verifiedAt(typedId)).toBeNull();
          const sent = await db.selectFrom("crm_messages").select(["customer_id", "status"]).where("automation_id", "=", welcome).execute();
          // Queued, or already handed to the sender by the same tick.
          expect(sent.map((m) => m.customer_id)).toEqual([provenId]);
          expect(["queued", "sent"]).toContain(sent[0].status);
          expect(await pointsOf(typedId)).toBe(4);
        } finally {
          await db.updateTable("crm_automations").set({ is_active: false }).where("id", "=", welcome).execute();
        }
      },
    },
    {
      row: "G2 migration 0099 backfill: an old order whose number the guest proved is guest_proven; a typed one, one replaced since, and a cashier's stay unproven",
      run: async () => {
        const text = await readFile(path.join(process.cwd(), "db/migrations/0099_order_phone_origin.sql"), "utf8");
        const backfill = text.slice(text.indexOf("-- BACKFILL:begin"), text.indexOf("-- BACKFILL:end"));
        expect(backfill).toContain("UPDATE orders");
        const provenPhone = nextPhone();
        await member(provenPhone);
        const a = await webOrder({ proven: provenPhone });
        const typedPhone = nextPhone();
        const typedId = await member(typedPhone);
        await db.updateTable("crm_identities").set({ verified_at: clock }).where("merchant_id", "=", MERCHANT).where("customer_id", "=", typedId).execute();
        const b = await webOrder({ typed: typedPhone });
        const replacedPhone = nextPhone();
        await member(replacedPhone);
        const c = await webOrder({ proven: replacedPhone });
        const d = await cartOrder(nextPhone());
        for (const id of [a, b, c]) await serveAndPay(id, Number((await order(id)).grand_total));
        await serveAndPay(d, 40_000);
        await runCrmTick(db, clock);
        // C: the number was replaced after the guest proved it (the bug the origin column closes).
        await db.updateTable("orders").set({ customer_phone: nextPhone() }).where("id", "=", c).execute();
        // As if from before the migration.
        await db.updateTable("orders").set({ customer_phone_origin: null }).where("id", "in", [a, b, c, d]).execute();
        await sql.raw(backfill).execute(db);
        const origins = await Promise.all([a, b, c, d].map(async (id) => (await originOf(id)).customer_phone_origin));
        expect(origins).toEqual(["guest_proven", null, null, null]);
      },
    },
    {
      row: "Q5 m1: the guest's own voucher on the order: the refusal does not tell the cashier to remove it, and nothing changes",
      run: async () => {
        const phone = nextPhone();
        const id = await cartOrder(phone);
        // As a web order carries it: no cashier applied it (applied_by null), so the till cannot remove it.
        await db.insertInto("order_discounts").values({ order_id: id, name: "Voucher tamu", amount: 5_000, crm_voucher_redemption_id: randomUUID(), applied_by: null }).execute();
        const answer = await request("POST", `orders/${id}/customer-phone`, { phone: nextPhone(), replace: true });
        expect([answer.status, answer.json.error?.details]).toEqual([409, { reason: "one_voucher", removable: false }]);
        expect(answer.json.error?.message).toBe("Pesanan ini memakai voucher tamu, jadi nomornya tidak bisa diganti.");
        expect(answer.json.error?.message).not.toContain("Hapus");
        expect((await order(id)).customer_phone).toBe(phone);
      },
    },
    {
      row: "Q6 m2: Counter takes Indonesian mobile numbers only; an order queued offline and web checkout keep the wider rule",
      run: async () => {
        const id = await newOrder();
        for (const phone of ["+1 555 0100", "+65 9123 4567", "021 555 0100", "0812"]) {
          expect(await refusal("POST", `orders/${id}/customer-phone`, { phone })).toBe("400:invalid_input");
          expect(await refusal("GET", `customers/lookup?phone=${encodeURIComponent(phone)}`)).toBe("400:invalid_input");
          expect(await refusal("POST", `orders/${id}/member/code`, { phone })).toBe("400:invalid_input");
        }
        expect((await order(id)).customer_phone).toBeNull();
        // Web checkout still takes a tourist's number (normalizePhone is unchanged).
        expect(parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: [{ dishId: kopi, qty: 1, note: null, options: [] }], customerName: "Turis", customerPhone: "+65 9123 4567", expectedGrandTotal: 20_000 }).customerPhone).toBe("+6591234567");
      },
    },

    // ---- Paying and cancelling (existing paths, checked with a Counter hold).
    {
      row: "P1 paid at the counter: the hold committed, the voucher used",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId);
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        await payCash(id, 30_000);
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["committed"]);
        expect(await voucherStatus(voucher.id)).toBe("used");
      },
    },
    {
      row: "P2 cancelled: the hold released, the voucher back",
      run: async () => {
        const phone = nextPhone();
        const customerId = await member(phone);
        const voucher = await personalVoucher(customerId);
        const id = await newOrder();
        await proveByCode(id, phone);
        await call("POST", `orders/${id}/member-voucher`, { code: voucher.code });
        await call("POST", `orders/${id}/cancel`, { reason: "Tamu batal" });
        expect((await redemptions(id)).map((r) => r.status)).toEqual(["released"]);
        expect(await voucherStatus(voucher.id)).toBe("active");
      },
    },
  ];

  for (const { row, run } of rows) it(row, run);

  it("T4 the privacy guard catches a leak (broken once on purpose)", () => {
    const phone = "+6281234567890";
    expect(() => noLeak({ phone: maskPhone(phone) }, phone)).not.toThrow();
    expect(() => noLeak({ phone }, phone)).toThrow(LeakError);
    expect(() => noLeak({ phone: "081234567890" }, phone)).toThrow(LeakError);
    expect(() => noLeak({ member: { ledger: [] } }, phone)).toThrow(LeakError);
    expect(() => noLeak({ id: "c-1" }, phone, "c-1")).toThrow(LeakError);
  });

  // ------------------------------------------------------------------ The shift anomaly (A)
  // Last: each row runs in a shift of its own, and the first closes the shift the cases above share.
  // The count is uses at the till per member per shift, not the vouchers left on orders (PM, #607):
  // use, remove, use is two uses.
  /** Closes the shift open on this device, if any. */
  const closeShift = async () => {
    const open = await call("GET", "shifts/current");
    if (!open) return null;
    const shiftId: string = open.shift?.id ?? open.id;
    const summary = await call("GET", `shifts/${shiftId}`);
    await call("POST", `shifts/${shiftId}/close`, { countedCash: summary.expectedCash ?? summary.cash?.expected ?? 0 });
    return shiftId;
  };
  /** One paid order with a member voucher used, then removed and used again `removals` times. */
  const voucherOnOrder = async (phone: string, customerId: string, minute: number, removals: number) => {
    const voucher = await personalVoucher(customerId, { name: `Voucher A ${minute}` });
    const id = await newOrder();
    const now = at(minute);
    await proveByCode(id, phone, now);
    let applied = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code }, { now });
    for (let i = 0; i < removals; i++) {
      await call("DELETE", `orders/${id}/discounts/${applied.discounts[0].id}`, undefined, { now });
      applied = await call("POST", `orders/${id}/member-voucher`, { code: voucher.code }, { now });
    }
    expect(applied.discounts).toHaveLength(1);
    await payCash(id, 30_000);
  };
  const shiftRows: {
    row: string;
    /** Per guest, one entry per order: how many times its voucher was removed and used again. */
    guests: number[][];
    /** The reason's count and rupiah, and each guest's part of the text; null: not flagged for this. */
    expected: { count: number; amount: number; parts: (string | null)[] } | null;
    /** The owner's shift page: per guest, the uses and removals in order. */
    page?: string[][];
  }[] = [
    {
      row: "A1 three vouchers to one number flag the shift with the number masked; two to another do not",
      guests: [[0, 0, 0], [0, 0]],
      expected: { count: 3, amount: 30_000, parts: ["3 kali ke {phone}", null] },
    },
    {
      row: "A2 use → remove → use, twice on one number: four uses, two vouchers left, the shift is flagged",
      guests: [[1, 1]],
      expected: { count: 4, amount: 20_000, parts: ["4 kali ke {phone} (2 dihapus lagi)"] },
      page: [["applied", "removed", "applied", "applied", "removed", "applied"]],
    },
    {
      row: "A3 use → remove → use once: two uses stay under the line",
      guests: [[1]],
      expected: null,
    },
  ];
  for (const { row, guests, expected, page } of shiftRows) {
    it(row, async () => {
      // The table moves the clock 20 minutes a row; a fresh login keeps the session inside its lifetime.
      sessions.owner = (await call("POST", "auth/login", { email: "budi@pelanggan.test", password: PASSWORD })).sessionToken;
      await closeShift();
      await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
      const phones: string[] = [];
      let minute = 0;
      for (const orders of guests) {
        const phone = nextPhone();
        const customerId = await member(phone);
        phones.push(phone);
        for (const removals of orders) await voucherOnOrder(phone, customerId, minute++, removals);
      }
      const shiftId = (await closeShift())!;
      const anomaly = await db.selectFrom("shift_anomalies").select(["flagged", "reasons", "metrics", "rules_version"]).where("shift_id", "=", shiftId).executeTakeFirstOrThrow();
      const repeat = (anomaly.reasons as Loose[]).find((r) => r.signal === "member_redeem_repeat");
      expect(anomaly.rules_version).toBe(RULES_VERSION);
      for (const phone of phones) {
        noLeak(anomaly.reasons, phone);
        noLeak(anomaly.metrics, phone);
      }
      if (!expected) return expect(repeat).toBeUndefined();
      expect(anomaly.flagged).toBe(true);
      expect(repeat).toMatchObject({ count: expected.count, amount: expected.amount });
      expected.parts.forEach((part, g) => {
        const masked = maskPhone(phones[g]);
        if (part) expect(repeat.text).toContain(part.replace("{phone}", masked));
        else expect(repeat.text).not.toContain(masked);
      });
      if (!page) return;
      const detail = await shiftAnomalyDetail(db, { merchantId: MERCHANT, storeIds: null }, shiftId);
      expect(page).toEqual(phones.map((_, g) => detail!.memberRedeems.filter((r) => r.guest === g + 1).map((r) => r.action)));
      noLeak(detail!.memberRedeems, phones[0]);
    });
  }

  // ------------------------------------------------------------------ The earning anomaly (#608, PM on #610)
  // R-CTR-3-26: a number the cashier gave to 3 or more orders that earn in one shift, or a staff or store
  // number on one, flags the shift; only flags, the orders and points go on. Each row runs in a shift
  // of its own. Only numbers the cashier gave count (typed in the cart, or kept by "Cari").
  type EarnOrder = "cart" | "lookup" | "not_given" | "unpaid";
  const earnRows: { row: string; orders: EarnOrder[]; number?: "staff" | "store"; expected: string[] }[] = [
    { row: "E1 one number the cashier gave to 3 orders that earn (cart, Cari, Cari) flags the shift, masked", orders: ["cart", "lookup", "lookup"], expected: ["number_earn_repeat"] },
    { row: "E2 two orders to one number stay under the line", orders: ["cart", "lookup"], expected: [] },
    { row: "E3 a staff member's number on one order flags the shift, masked", orders: ["lookup"], number: "staff", expected: ["staff_number_earn"] },
    { row: "E3b the store's own number on one order flags the shift", orders: ["cart"], number: "store", expected: ["staff_number_earn"] },
    { row: "E4 a number the cashier did not give (a guest's own) is not counted: two given and one not stay under", orders: ["cart", "lookup", "not_given"], expected: [] },
    { row: "E5 an order not paid does not earn: two paid and one open stay under", orders: ["cart", "lookup", "unpaid"], expected: [] },
  ];
  for (const { row, orders, number, expected } of earnRows) {
    it(row, async () => {
      sessions.owner = (await call("POST", "auth/login", { email: "budi@pelanggan.test", password: PASSWORD })).sessionToken;
      await closeShift();
      await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
      const phone = nextPhone();
      await member(phone);
      const ownerMembership = (await db.selectFrom("memberships as m").innerJoin("users as u", "u.id", "m.user_id").select("m.id").where("u.email", "=", "budi@pelanggan.test").executeTakeFirstOrThrow()).id;
      const storePhone = (await db.selectFrom("stores").select("phone").where("id", "=", STORE).executeTakeFirstOrThrow()).phone;
      if (number === "staff") await db.insertInto("owner_summary_recipients").values({ merchant_id: MERCHANT, membership_id: ownerMembership, name: "Budi", phone }).execute();
      if (number === "store") await db.updateTable("stores").set({ phone: localForm(phone) }).where("id", "=", STORE).execute();
      try {
        for (const kind of orders) {
          let id: string;
          if (kind === "cart" || kind === "unpaid") {
            id = randomUUID();
            await call("POST", "orders", { id, channel: "takeaway", printKitchen: false, customerPhone: phone, items: [{ id: randomUUID(), dishId: kopi, qty: 2 }] });
          } else {
            id = await newOrder();
            if (kind === "lookup") await call("POST", `orders/${id}/customer-phone`, { phone: localForm(phone) });
            // A number on the order that no cashier gave, as a web guest's own.
            else await db.updateTable("orders").set({ customer_phone: phone }).where("id", "=", id).execute();
          }
          if (kind !== "unpaid") await serveAndPay(id, 40_000);
        }
        const shiftId = (await closeShift())!;
        const anomaly = await db.selectFrom("shift_anomalies").select(["flagged", "reasons", "metrics"]).where("shift_id", "=", shiftId).executeTakeFirstOrThrow();
        noLeak(anomaly.reasons, phone);
        noLeak(anomaly.metrics, phone);
        const found = (anomaly.reasons as Loose[]).filter((r) => r.signal === "number_earn_repeat" || r.signal === "staff_number_earn");
        expect(found.map((r) => r.signal)).toEqual(expected);
        if (!expected.length) return;
        expect(anomaly.flagged).toBe(true);
        for (const r of found) expect(r.text).toContain(maskPhone(phone));
        const detail = await shiftAnomalyDetail(db, { merchantId: MERCHANT, storeIds: null }, shiftId);
        expect(detail!.numberEarnings.map((e) => [e.source, e.phone, e.staff])).toEqual(
          orders.map((kind) => [kind === "lookup" ? "lookup" : "order_create", maskPhone(phone), Boolean(number)]),
        );
        noLeak(detail!.numberEarnings, phone);
      } finally {
        await db.deleteFrom("owner_summary_recipients").where("merchant_id", "=", MERCHANT).execute();
        await db.updateTable("stores").set({ phone: storePhone }).where("id", "=", STORE).execute();
      }
    });
  }

  // QA M1 on #610 (item 3): a number the cashier replaced flags the shift and is listed; a guest's proof
  // of a new number is listed only. Hermes delta 1 on #610: an order earns for the shift that gave the
  // number and for the shift that took its payment, so splitting the two never hides it.
  const openFreshShift = async () => {
    sessions.owner = (await call("POST", "auth/login", { email: "budi@pelanggan.test", password: PASSWORD })).sessionToken;
    await closeShift();
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
  };
  const anomalyOf = (shiftId: string) => db.selectFrom("shift_anomalies").select(["flagged", "reasons", "metrics"]).where("shift_id", "=", shiftId).executeTakeFirstOrThrow();
  const replaceRows: { row: string; by: "cashier" | "proof"; flagged: boolean }[] = [
    { row: "R1 the cashier replaced a number (with the confirm): the shift is flagged, number_replaced, both numbers masked", by: "cashier", flagged: true },
    { row: "R2 a guest proved a new number over the old one: listed on the shift page, not flagged", by: "proof", flagged: false },
  ];
  for (const { row, by, flagged } of replaceRows) {
    it(row, async () => {
      await openFreshShift();
      const first = nextPhone();
      const second = nextPhone();
      await member(second);
      const id = await cartOrder(first);
      if (by === "cashier") await call("POST", `orders/${id}/customer-phone`, { phone: second, replace: true });
      else await proveByCode(id, second);
      const shiftId = (await closeShift())!;
      const anomaly = await anomalyOf(shiftId);
      for (const phone of [first, second]) {
        noLeak(anomaly.reasons, phone);
        noLeak(anomaly.metrics, phone);
      }
      const reason = (anomaly.reasons as Loose[]).find((r) => r.signal === "number_replaced");
      const orderNo = (await db.selectFrom("orders").select("order_no").where("id", "=", id).executeTakeFirstOrThrow()).order_no;
      if (flagged) {
        expect(anomaly.flagged).toBe(true);
        expect(reason.text).toBe(`Nomor pelanggan di pesanan diganti kasir pada 1 pesanan: ${orderNo} (${maskPhone(first)} → ${maskPhone(second)}).`);
      } else {
        expect(reason).toBeUndefined();
      }
      const detail = await shiftAnomalyDetail(db, { merchantId: MERCHANT, storeIds: null }, shiftId);
      expect(detail!.numberReplacements.map((r) => [r.orderNo, r.from, r.to, r.source])).toEqual([[orderNo, maskPhone(first), maskPhone(second), by === "cashier" ? "lookup" : "proof"]]);
      noLeak(detail!.numberReplacements, first);
      noLeak(detail!.numberReplacements, second);
    });
  }

  it("E6 numbers given in one shift and paid in the next: both shifts own the earning (Hermes delta 1 on #610)", async () => {
    await openFreshShift();
    const phone = nextPhone();
    await member(phone);
    const ids = [await cartOrder(phone), await cartOrder(phone), await cartOrder(phone)];
    const giving = (await closeShift())!;
    // Not completed yet when the giving shift closes: it earned nothing then.
    expect((await anomalyOf(giving)).reasons as Loose[]).not.toContainEqual(expect.objectContaining({ signal: "number_earn_repeat" }));
    await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
    for (const id of ids) await serveAndPay(id, 40_000);
    const paying = (await closeShift())!;
    const earned = (s: { reasons: unknown }) => (s.reasons as Loose[]).some((r) => r.signal === "number_earn_repeat");
    expect(earned(await anomalyOf(paying))).toBe(true);
    const detail = await shiftAnomalyDetail(db, { merchantId: MERCHANT, storeIds: null }, paying);
    expect(detail!.numberEarnings.map((e) => e.given)).toEqual([false, false, false]);
    // Scored again (as a rules change does), the giving shift owns it too.
    await scoreShifts(db, MERCHANT, [giving], clock);
    expect(earned(await anomalyOf(giving))).toBe(true);
  });

  // ------------------------------------------------------------------ Closing with orders left open (Hermes on #607)
  // Last of all: each row opens a shift of its own and closes the shift or the day.
  /** An order on the open shift with a member voucher on it; paid in full when `pay`. */
  const voucherLeftOn = async (minute: number, pay: boolean) => {
    const phone = nextPhone();
    const customerId = await member(phone);
    const voucher = await personalVoucher(customerId, { name: `Voucher tutup ${minute}` });
    const id = await newOrder();
    await proveByCode(id, phone, at(minute));
    await call("POST", `orders/${id}/member-voucher`, { code: voucher.code }, { now: at(minute) });
    if (pay) await payCash(id, 30_000);
    return { id, voucher };
  };
  const closeRows: { row: string; close: (shiftId: string) => Promise<number> }[] = [
    {
      row: "H2 a shift closed with orders still open gives their vouchers back and counts them in the answer",
      close: async (shiftId) => {
        const summary = await call("GET", `shifts/${shiftId}`);
        const done = await call("POST", `shifts/${shiftId}/close`, { countedCash: summary.expectedCash });
        return done.shift.releasedVoucherHolds;
      },
    },
    {
      row: "H2b a business day closed with orders still open gives their vouchers back and counts them in the report",
      close: async () => (await call("POST", "day-closings", { allowOpenShifts: true })).releasedVoucherHolds,
    },
  ];
  for (const { row, close } of closeRows) {
    it(row, async () => {
      // The table moves the clock 20 minutes a row; a fresh login keeps the session inside its lifetime.
      sessions.owner = (await call("POST", "auth/login", { email: "budi@pelanggan.test", password: PASSWORD })).sessionToken;
      await closeShift();
      await call("POST", "shifts", { id: randomUUID(), openingCash: 100_000 });
      const opened = await call("GET", "shifts/current");
      const shiftId: string = opened.shift?.id ?? opened.id;
      const paid = await voucherLeftOn(0, true);
      const open = [await voucherLeftOn(1, false), await voucherLeftOn(2, false)];
      // The CRM relay runs between, as it does every minute in production (QA C1 on #607).
      expect((await runCrmTick(db, clock)).relay.failed).toBe(0);
      expect(await close(shiftId)).toBe(2);
      for (const o of open) {
        expect((await redemptions(o.id)).map((r) => r.status)).toEqual(["released"]);
        expect(await voucherStatus(o.voucher.id)).toBe("active");
      }
      expect((await redemptions(paid.id)).map((r) => r.status)).toEqual(["committed"]);
    });
  }
});

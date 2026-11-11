import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { eraseCustomer, identifyCustomer, recordConsent } from "@/server/crm/customers";
import { createOtp, guestLoyalty, hashOtp, OTP_MAX_ATTEMPTS, readGuestSession, recordOtpSend, startGuestSession, verifyOtp } from "@/server/crm/guest";
import { configuredSender, otpSendingAvailable } from "@/server/crm/providers";
import { dispatchDueMessages, saveTemplate } from "@/server/crm/messaging";
import { ERASED_NUMBER_MESSAGE } from "@/server/crm/erased-identities";
import { adjustPoints } from "@/server/crm/points";
import { ensureProgram, saveProgram, PROGRAM_DEFAULTS } from "@/server/crm/program";
import { ChannelSender, FakeMessageSender, ProviderError, type MessageSender } from "@/server/crm/sender";
import { suppressAddress } from "@/server/crm/email-suppression";
import { issueVoucher, redeemReward, saveVoucherProgram, type VoucherProgramInput } from "@/server/crm/vouchers";

/** The stamp reward is on sale everywhere: these tests are not about T-31. */
const ALWAYS_ON_SALE = async () => true;

vi.mock("server-only", () => ({}));

/*
 * A gate on the guest session read, so a test can stop a checkout between its repeat check and its
 * pricing (#529): placeGuestOrder reads the session right after the check. Off unless a test arms it,
 * and then it holds one read only.
 */
const sessionGate = vi.hoisted(() => ({ hold: null as null | { reached: () => void; released: Promise<void> } }));
vi.mock("@/server/crm/guest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/crm/guest")>();
  return {
    ...actual,
    readGuestSession: async (...args: Parameters<typeof actual.readGuestSession>) => {
      const hold = sessionGate.hold;
      if (hold) {
        sessionGate.hold = null;
        hold.reached();
        await hold.released;
      }
      return actual.readGuestSession(...args);
    },
  };
});

/** Holds the next guest session read: `atGate` resolves once a checkout waits there, `release` lets it go on. */
function pauseNextSessionRead() {
  let reached!: () => void;
  let release!: () => void;
  const atGate = new Promise<void>((resolve) => (reached = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  sessionGate.hold = { reached, released };
  return { atGate, release };
}

const { GuestOrderError, parseGuestOrderInput, placeGuestOrder, quoteGuestOrder } = await import("@/server/order/place");
const { runCrmTick } = await import("@/server/crm-bridge");
const { GuestLoyaltyError, identifyGuest, issueGuestMemberQr, loyaltyView, MEMBER_QR_REFRESH_SECONDS, redeemGuestReward, requestGuestEmail, sendDueEmailConfirmations, stopGuestEmailPromo, verifyGuest } = await import("@/server/order/loyalty");
const { confirmEmailOptIn } = await import("@/server/crm/email-optin");
const { MEMBER_TOKEN_TTL_SECONDS, redeemMemberToken } = await import("@/server/crm/members");
const { loadSenderNames } = await import("@/server/crm-bridge");
const { senderNameFor } = await import("@/server/crm/sender-names");

/*
 * Guest loyalty in Servana Order (ADR-035) against PostgreSQL: verification codes, the guest's points
 * and vouchers, vouchers at checkout and rewards bought with points. Uses the dev seed's Nostro Cafe
 * (one store, Tebet) and adds a second store to check store scoping.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const SLUG = "nostro-cafe";
// Saturday 12:00 in Jakarta.
const NOON = new Date("2026-09-26T12:00:00+07:00");
const TAKEAWAY = { kind: "store", storeCode: "TBT", channel: "takeaway" } as const;
const minutes = (n: number) => new Date(NOON.getTime() + n * 60_000);

let phoneSeq = 100;
/** A fresh number per test, so rate limits and codes of one test never meet another's. */
const nextPhone = () => `+62812000${String(phoneSeq++).padStart(4, "0")}`;
const nextIp = () => `203.0.113.${phoneSeq++ % 250}`;

describe.skipIf(!testDatabaseUrl)("guest loyalty against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let otherStore: string;
  const dish: Record<string, string> = {};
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

  const loyaltyError = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof GuestLoyaltyError) return error;
      throw error;
    }
    throw new Error("expected a GuestLoyaltyError");
  };
  const orderError = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof GuestOrderError) return error;
      throw error;
    }
    throw new Error("expected a GuestOrderError");
  };

  /** Signs a number in through the WhatsApp code, as the loyalty sheet does. */
  async function signIn(phone: string, now = NOON): Promise<string> {
    const ip = nextIp();
    const sent = await identifyGuest(db, SLUG, TAKEAWAY, { phone, ip }, whatsapp, now);
    expect(sent.state).toBe("code_sent");
    const code = whatsapp.sent.at(-1)!.otp!.code;
    return (await verifyGuest(db, SLUG, TAKEAWAY, { phone, code, ip }, now)).token;
  }

  async function member(phone: string, points = 0): Promise<string> {
    const customerId = (await identifyCustomer(crm, MERCHANT, { phone, name: "Rani Putri" }, NOON))!.customerId;
    if (points) await adjustPoints(crm, { merchantId: MERCHANT, customerId, points, note: "Saldo awal", membershipId: randomUUID(), now: minutes(-60) });
    return customerId;
  }

  async function personalVoucher(customerId: string, input: Partial<VoucherProgramInput> = {}) {
    const programId = await saveVoucherProgram(crm, MERCHANT, null, { ...base, ...input });
    const voucher = await db.transaction().execute((trx) => issueVoucher(crmDb(trx) as never, { merchantId: MERCHANT, programId, customerId, reason: "manual", now: minutes(-30) }));
    return { programId, code: voucher.code };
  }

  const order = (items: { dish: string; qty?: number }[], expectedGrandTotal: number, extra: { key?: string; voucherCode?: string | null } = {}) =>
    parseGuestOrderInput({
      idempotencyKey: extra.key ?? randomUUID(),
      channel: "takeaway",
      items: items.map((item) => ({ dishId: dish[item.dish], qty: item.qty ?? 1, note: null, options: [] })),
      expectedGrandTotal,
      voucherCode: extra.voucherCode ?? undefined,
    });

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    // The till takes cash, so orders paid at the counter can be placed (review 5566249844 of #201).
    await client.query("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) SELECT id, 'cash_at_counter' FROM merchants ON CONFLICT DO NOTHING");
    // These suites are about the order, not the contact form: their takeaway guests leave the phone empty (#164 covers the requirement).
    await client.query("UPDATE merchant_settings SET require_phone = false");
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 8 }) }) });
    crm = crmDb(db);

    const category = await db.insertInto("categories").values({ merchant_id: MERCHANT, name: "Kopi", sort_order: 0 }).returning("id").executeTakeFirstOrThrow();
    for (const [index, [name, price]] of ([["Kopi Susu", 25_000], ["Croissant", 30_000]] as const).entries()) {
      dish[name] = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name, base_price: price }).returning("id").executeTakeFirstOrThrow()).id;
      await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: dish[name], sort_order: index }).execute();
    }
    await db
      .insertInto("store_hours")
      .values([1, 2, 3, 4, 5, 6, 7].map((day) => ({ store_id: STORE, day_of_week: day, open_time: "07:00", close_time: "22:00" })))
      .execute();
    await db.updateTable("store_channels").set({ payment_timing: "pay_at_counter" }).where("store_id", "=", STORE).execute();
    otherStore = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "BLM", name: "Nostro Cafe Blok M" }).returning("id").executeTakeFirstOrThrow()).id;
    await ensureProgram(crm, MERCHANT);
  });

  beforeEach(async () => {
    whatsapp.sent.length = 0;
    await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: true });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe("whether guests are offered points", () => {
    it("offers nothing until the merchant saves an active programme in Studio", async () => {
      // CRM makes the row with defaults on its own (the first relayed order, the first CRM page).
      await db.deleteFrom("crm_programs").where("merchant_id", "=", MERCHANT).execute();
      expect(await loyaltyView(db, SLUG, TAKEAWAY, null, true, NOON)).toMatchObject({ active: false, available: false, session: null, member: null });
      await ensureProgram(crm, MERCHANT);
      expect(await loyaltyView(db, SLUG, TAKEAWAY, null, true, NOON)).toMatchObject({ active: false, available: false });
      expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone: nextPhone(), ip: nextIp() }, whatsapp, NOON))).toMatchObject({ code: "program_inactive" });
      expect(whatsapp.sent).toHaveLength(0);

      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, isActive: false });
      expect(await loyaltyView(db, SLUG, TAKEAWAY, null, true, NOON)).toMatchObject({ active: false, available: false });

      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS });
      expect(await loyaltyView(db, SLUG, TAKEAWAY, null, true, NOON)).toMatchObject({ active: true, available: true });
    });

    it("refuses vouchers and rewards for a session once the programme is switched off", async () => {
      const phone = nextPhone();
      const customerId = await member(phone, 500);
      const { code } = await personalVoucher(customerId);
      const reward = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah nonaktif", pointsCost: 50 });
      const token = await signIn(phone);
      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, isActive: false });
      const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items: order([{ dish: "Croissant" }], 0).items, voucherCode: code }, NOON, token);
      expect(quote).toMatchObject({ discount: null, voucherError: { code: "program_inactive" } });
      expect(await loyaltyError(redeemGuestReward(db, SLUG, TAKEAWAY, token, { programId: reward, idempotencyKey: randomUUID(), ip: nextIp() }, NOON))).toMatchObject({ code: "program_inactive" });
      expect(await loyaltyView(db, SLUG, TAKEAWAY, token, true, NOON)).toMatchObject({ available: false, session: null, member: null });
      // Keep the reward out of the later catalogue checks.
      await db.updateTable("crm_voucher_programs").set({ is_active: false }).where("id", "=", reward).execute();
    });

    it("hides points when the programme asks for a code and no WhatsApp sender can send one", async () => {
      // Production without WhatsApp credentials or an approved code template.
      const verification = otpSendingAvailable({ NODE_ENV: "production" });
      expect(verification).toBe(false);
      const phone = nextPhone();
      await member(phone, 100);
      const signedIn = await signIn(phone);
      expect(await loyaltyView(db, SLUG, TAKEAWAY, signedIn, verification, NOON)).toMatchObject({ active: true, requiresVerification: true, available: false, session: null, member: null });
      expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone: nextPhone(), ip: nextIp() }, configuredSender({ NODE_ENV: "production" }), NOON))).toMatchObject({
        code: "verification_unavailable",
      });

      // Without verification the programme needs no sender.
      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: false });
      expect(await loyaltyView(db, SLUG, TAKEAWAY, null, verification, NOON)).toMatchObject({ requiresVerification: false, available: true });
    });
  });

  describe("member QR for the till (#403)", () => {
    it("only a verified member's session gets one; it lasts 90 seconds, works once and only here", async () => {
      expect(MEMBER_TOKEN_TTL_SECONDS).toBe(90);
      expect(MEMBER_QR_REFRESH_SECONDS).toBeLessThan(MEMBER_TOKEN_TTL_SECONDS);
      const phone = nextPhone();
      const customerId = await member(phone, 100);
      const token = await signIn(phone);
      const qr = await issueGuestMemberQr(db, SLUG, TAKEAWAY, token, NOON);
      expect(qr.token).toMatch(/^svm_[A-Za-z0-9_-]{32}$/);
      expect(qr.expiresAt.getTime() - NOON.getTime()).toBe(90_000);
      expect(qr.refreshInSeconds).toBe(60);
      expect(await redeemMemberToken(crm, randomUUID(), qr.token, null, minutes(1))).toBeNull();
      expect(await redeemMemberToken(crm, MERCHANT, qr.token, null, minutes(1))).toBe(customerId);
      expect(await redeemMemberToken(crm, MERCHANT, qr.token, null, minutes(1))).toBeNull();
      const late = await issueGuestMemberQr(db, SLUG, TAKEAWAY, token, NOON);
      expect(await redeemMemberToken(crm, MERCHANT, late.token, null, new Date(NOON.getTime() + 90_000))).toBeNull();
      // 20 per number in 15 minutes (a QR every minute while open), not per address.
      for (let i = 2; i < 20; i++) await issueGuestMemberQr(db, SLUG, TAKEAWAY, token, NOON);
      expect(await loyaltyError(issueGuestMemberQr(db, SLUG, TAKEAWAY, token, NOON))).toMatchObject({ code: "rate_limited" });
    });

    it("tells an erased guest why the QR is unavailable (#624)", async () => {
      const phone = nextPhone();
      const customerId = await member(phone, 10);
      const token = await signIn(phone);
      await eraseCustomer(crm, MERCHANT, customerId, null, NOON);
      // Erasing ends the guest's session (#748); signing in again with the number reads the reason.
      expect(await loyaltyError(issueGuestMemberQr(db, SLUG, TAKEAWAY, token, NOON))).toMatchObject({ code: "not_signed_in" });
      const again = await signIn(phone);
      expect(await loyaltyError(issueGuestMemberQr(db, SLUG, TAKEAWAY, again, NOON))).toMatchObject({ code: "not_found", message: ERASED_NUMBER_MESSAGE });
    });

    it("lets an erased guest sign up again with a new code, and only then lifts the marker (#748)", async () => {
      for (const promo of [false, true]) {
        const phone = nextPhone();
        const customerId = await member(phone, 10);
        await signIn(phone);
        await eraseCustomer(crm, MERCHANT, customerId, null, NOON);
        const token = await signIn(phone);
        // The verified view says the data was erased; it is not offered to anyone who has not proven the number.
        expect(await loyaltyView(db, SLUG, TAKEAWAY, token, true, NOON)).toMatchObject({ erased: true, member: null });

        const ip = nextIp();
        const later = new Date(NOON.getTime() + 60_000);
        const sent = await identifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, verify: true, token, ip }, whatsapp, later);
        expect(sent.state).toBe("code_sent");
        const code = whatsapp.sent.at(-1)!.otp!.code;
        const rejoined = await verifyGuest(db, SLUG, TAKEAWAY, { phone: null, code, ip, token, rejoin: true, promo }, later);

        const view = await loyaltyView(db, SLUG, TAKEAWAY, rejoined.token, true, later);
        expect(view.erased).toBe(false);
        expect(view.member).toMatchObject({ points: 0 });
        const again = await identifyCustomer(crm, MERCHANT, { phone }, NOON);
        const consent = await db.selectFrom("crm_consents").select("granted").where("customer_id", "=", again!.customerId).where("channel", "=", "whatsapp").where("source", "=", "poin_saya").execute();
        expect(consent.map((row) => row.granted)).toEqual(promo ? [true] : []);
      }
    });

    it("keeps the marker, and offers the new profile, when the number is only signed in again (#748)", async () => {
      const phone = nextPhone();
      const customerId = await member(phone, 10);
      await signIn(phone);
      await eraseCustomer(crm, MERCHANT, customerId, null, NOON);
      const token = await signIn(phone);
      expect(await loyaltyView(db, SLUG, TAKEAWAY, token, true, NOON)).toMatchObject({ erased: true });
    });

    it("refuses no session, a number typed without a code, a number with no member, and the programme off", async () => {
      expect(await loyaltyError(issueGuestMemberQr(db, SLUG, TAKEAWAY, null, NOON))).toMatchObject({ code: "not_signed_in" });
      const typed = nextPhone();
      await member(typed);
      const unverified = await startGuestSession(crm, { merchantId: MERCHANT, phone: typed, verified: false, now: NOON, rewardOnSale: null });
      expect(await loyaltyError(issueGuestMemberQr(db, SLUG, TAKEAWAY, unverified.token, NOON))).toMatchObject({ code: "verification_required" });
      const stranger = await signIn(nextPhone());
      expect(await loyaltyError(issueGuestMemberQr(db, SLUG, TAKEAWAY, stranger, NOON))).toMatchObject({ code: "not_found" });
      const phone = nextPhone();
      const customerId = await member(phone);
      const token = await signIn(phone);
      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, isActive: false });
      expect(await loyaltyError(issueGuestMemberQr(db, SLUG, TAKEAWAY, token, NOON))).toMatchObject({ code: "program_inactive" });
      const typedId = (await identifyCustomer(crm, MERCHANT, { phone: typed }, NOON))!.customerId;
      expect(await db.selectFrom("crm_member_tokens").select("id").where("customer_id", "in", [customerId, typedId]).execute()).toEqual([]);
    });
  });

  describe("guest sessions", () => {
    it("records when a session was last used, at most every five minutes", async () => {
      const phone = nextPhone();
      const session = await startGuestSession(crm, { merchantId: MERCHANT, phone, verified: true, now: NOON, rewardOnSale: ALWAYS_ON_SALE });
      const seen = async () => (await db.selectFrom("crm_guest_sessions").select("last_seen_at").where("phone", "=", phone).executeTakeFirstOrThrow()).last_seen_at;
      expect(await readGuestSession(crm, MERCHANT, session.token, minutes(4))).toMatchObject({ phone, verified: true });
      expect(await seen()).toEqual(NOON);
      await readGuestSession(crm, MERCHANT, session.token, minutes(6));
      expect(await seen()).toEqual(minutes(6));
      await readGuestSession(crm, MERCHANT, session.token, minutes(10));
      expect(await seen()).toEqual(minutes(6));
      // Another merchant's pages never read or touch it.
      expect(await readGuestSession(crm, randomUUID(), session.token, minutes(30))).toBeNull();
      expect(await seen()).toEqual(minutes(6));
    });
  });

  describe("verification codes", () => {
    it("stores only a salted hash of the code, and the right code works once", async () => {
      const phone = nextPhone();
      const otp = await createOtp(crm, { merchantId: MERCHANT, phone, now: NOON, code: "123456" });
      await recordOtpSend(crm, MERCHANT, otp.id, { ok: true, providerMessageId: "fake-1" }, NOON);
      const row = await db.selectFrom("crm_phone_otps").selectAll().where("id", "=", otp.id).executeTakeFirstOrThrow();
      expect(row.code_hash).toBe(hashOtp(otp.id, phone, "123456"));
      expect(row.code_hash).not.toContain("123456");
      // The same code for another number, or another row, hashes differently.
      expect(hashOtp(otp.id, nextPhone(), "123456")).not.toBe(row.code_hash);
      expect(hashOtp(randomUUID(), phone, "123456")).not.toBe(row.code_hash);

      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "654321", now: minutes(1) })).toEqual({ ok: false, reason: "wrong", attemptsLeft: OTP_MAX_ATTEMPTS - 1 });
      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "123456", now: minutes(1) })).toEqual({ ok: true });
      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "123456", now: minutes(1) })).toEqual({ ok: false, reason: "no_code" });
    });

    it("expires after five minutes", async () => {
      const phone = nextPhone();
      const otp = await createOtp(crm, { merchantId: MERCHANT, phone, now: NOON, code: "222222" });
      await recordOtpSend(crm, MERCHANT, otp.id, { ok: true, providerMessageId: "fake-2" }, NOON);
      expect(otp.expiresAt).toEqual(minutes(5));
      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "222222", now: minutes(5) })).toEqual({ ok: false, reason: "expired" });
    });

    it("stops working after five wrong codes, even for the right one", async () => {
      const phone = nextPhone();
      const otp = await createOtp(crm, { merchantId: MERCHANT, phone, now: NOON, code: "333333" });
      await recordOtpSend(crm, MERCHANT, otp.id, { ok: true, providerMessageId: "fake-3" }, NOON);
      for (let i = 1; i < OTP_MAX_ATTEMPTS; i++) {
        expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "000000", now: minutes(1) })).toMatchObject({ reason: "wrong", attemptsLeft: OTP_MAX_ATTEMPTS - i });
      }
      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "000000", now: minutes(1) })).toEqual({ ok: false, reason: "too_many" });
      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "333333", now: minutes(1) })).toEqual({ ok: false, reason: "too_many" });
    });

    it("accepts only the latest code, and never one that was not sent", async () => {
      const phone = nextPhone();
      const first = await createOtp(crm, { merchantId: MERCHANT, phone, now: NOON, code: "444444" });
      await recordOtpSend(crm, MERCHANT, first.id, { ok: true, providerMessageId: "fake-4" }, NOON);
      const second = await createOtp(crm, { merchantId: MERCHANT, phone, now: minutes(1), code: "555555" });
      await recordOtpSend(crm, MERCHANT, second.id, { ok: true, providerMessageId: "fake-5" }, minutes(1));
      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "444444", now: minutes(2) })).toMatchObject({ ok: false, reason: "wrong" });
      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "555555", now: minutes(2) })).toEqual({ ok: true });

      const unsent = await createOtp(crm, { merchantId: MERCHANT, phone, now: minutes(3), code: "666666" });
      await recordOtpSend(crm, MERCHANT, unsent.id, { ok: false, error: "provider down" }, minutes(3));
      expect(await verifyOtp(crm, { merchantId: MERCHANT, phone, code: "666666", now: minutes(3) })).toEqual({ ok: false, reason: "no_code" });
    });

    it("sends the code by WhatsApp and signs the guest in with a verified number", async () => {
      const phone = nextPhone();
      const ip = nextIp();
      const sent = await identifyGuest(db, SLUG, TAKEAWAY, { phone: `0${phone.slice(3)}`, ip }, whatsapp, NOON);
      expect(sent).toMatchObject({ state: "code_sent", expiresAt: minutes(5) });
      expect(sent.state === "code_sent" && sent.phone).not.toContain(phone.slice(-7, -3));
      expect(whatsapp.sent).toHaveLength(1);
      expect(whatsapp.sent[0]).toMatchObject({ channel: "whatsapp", to: phone });
      expect(whatsapp.sent[0].otp?.code).toMatch(/^\d{6}$/);
      // The code message names who sends it, as {{cabang}} does (teks-pesan §5).
      expect(whatsapp.sent[0].otp?.senderName).toBe(senderNameFor(await loadSenderNames(db, MERCHANT), STORE));
      expect(whatsapp.sent[0].otp?.senderName).toBeTruthy();
      const row = await db.selectFrom("crm_phone_otps").select(["sent_at", "provider_message_id"]).where("phone", "=", phone).executeTakeFirstOrThrow();
      expect(row.sent_at).toEqual(NOON);
      expect(row.provider_message_id).toBe(`fake-${(await db.selectFrom("crm_phone_otps").select("id").where("phone", "=", phone).executeTakeFirstOrThrow()).id}`);

      const wrong = await loyaltyError(verifyGuest(db, SLUG, TAKEAWAY, { phone, code: whatsapp.sent[0].otp!.code === "000000" ? "111111" : "000000", ip }, NOON));
      expect(wrong).toMatchObject({ code: "code_wrong", details: { attemptsLeft: 4 } });
      const session = await verifyGuest(db, SLUG, TAKEAWAY, { phone, code: whatsapp.sent[0].otp!.code, ip }, NOON);
      const view = await loyaltyView(db, SLUG, TAKEAWAY, session.token, true, NOON);
      expect(view).toMatchObject({ active: true, requiresVerification: true, session: { verified: true }, member: null });
      expect(view.session!.phone).not.toBe(phone);
      const cookieRow = await db.selectFrom("crm_guest_sessions").select("token_hash").where("phone", "=", phone).executeTakeFirstOrThrow();
      expect(cookieRow.token_hash).not.toBe(session.token);
    });

    it("limits codes to three per number and twenty per address in fifteen minutes", async () => {
      const phone = nextPhone();
      const ip = nextIp();
      for (let i = 0; i < 3; i++) await identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, whatsapp, minutes(10));
      expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, whatsapp, minutes(10)))).toMatchObject({ code: "rate_limited" });
      expect(whatsapp.sent).toHaveLength(3);
      // After the window the number can ask again.
      await expect(identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, whatsapp, minutes(26))).resolves.toMatchObject({ state: "code_sent" });

      for (let i = 0; i < 20; i++) await identifyGuest(db, SLUG, TAKEAWAY, { phone: nextPhone(), ip }, whatsapp, minutes(30));
      expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone: nextPhone(), ip }, whatsapp, minutes(30)))).toMatchObject({ code: "rate_limited" });
    });

    it("closes a code the provider could not send and tells the guest", async () => {
      const phone = nextPhone();
      const failing: MessageSender = { channels: ["whatsapp"], send: async () => Promise.reject(new ProviderError("Template paused", false)) };
      expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, failing, NOON))).toMatchObject({ code: "send_failed" });
      const row = await db.selectFrom("crm_phone_otps").select(["consumed_at", "error"]).where("phone", "=", phone).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ consumed_at: NOON, error: "Template paused" });
      expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone: nextPhone(), ip: nextIp() }, null, NOON))).toMatchObject({ code: "verification_unavailable" });
    });

    describe("a code by email when WhatsApp cannot take it", () => {
      const refusing: MessageSender = { channels: ["whatsapp"], send: async () => Promise.reject(new ProviderError("Session down", false)) };
      const addEmail = async (customerId: string, value: string, verified: boolean) =>
        db.insertInto("crm_identities").values({ merchant_id: MERCHANT, customer_id: customerId, kind: "email", value, verified_at: verified ? NOON : null }).execute();

      it("sends the same kind of code to a confirmed email, which then signs the guest in", async () => {
        const phone = nextPhone();
        await addEmail(await member(phone), "rani.fallback@contoh.id", true);
        const mailbox = new FakeMessageSender({ channels: ["email"] });
        const sender = new ChannelSender({ whatsapp: refusing, email: mailbox });
        const ip = nextIp();
        const sent = await identifyGuest(db, SLUG, TAKEAWAY, { phone, ip }, sender, NOON);
        expect(sent).toMatchObject({ state: "code_sent", via: "email", email: "ra***@contoh.id" });
        expect(mailbox.sent).toHaveLength(1);
        const mail = mailbox.sent[0];
        expect(mail).toMatchObject({ channel: "email", to: "rani.fallback@contoh.id", purpose: "transactional" });
        expect(mail.otp!.code).toMatch(/^\d{6}$/);
        // The failed WhatsApp code is closed, so only the emailed one works; same lifetime as a WhatsApp code.
        const rows = await db.selectFrom("crm_phone_otps").select(["consumed_at", "error", "sent_at", "expires_at"]).where("phone", "=", phone).orderBy("created_at").execute();
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({ error: "Session down" });
        expect(rows[1].sent_at).toEqual(new Date(NOON.getTime() + 1));
        expect(rows[1].expires_at).toEqual(new Date(NOON.getTime() + 1 + 300_000));
        const wrong = mail.otp!.code === "000000" ? "111111" : "000000";
        expect(await loyaltyError(verifyGuest(db, SLUG, TAKEAWAY, { phone, code: wrong, ip }, NOON))).toMatchObject({ code: "code_wrong", details: { attemptsLeft: 4 } });
        await expect(verifyGuest(db, SLUG, TAKEAWAY, { phone, code: mail.otp!.code, ip }, NOON)).resolves.toHaveProperty("token");
      });

      it("keeps WhatsApp first: no email when WhatsApp took the code", async () => {
        const phone = nextPhone();
        await addEmail(await member(phone), "rani.first@contoh.id", true);
        const mailbox = new FakeMessageSender({ channels: ["email"] });
        const sent = await identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, new ChannelSender({ whatsapp, email: mailbox }), NOON);
        expect(sent).toMatchObject({ via: "whatsapp" });
        expect(sent).not.toHaveProperty("email");
        expect(mailbox.sent).toHaveLength(0);
      });

      it("never uses an address the guest only typed, or one that bounced", async () => {
        const typed = nextPhone();
        await addEmail(await member(typed), "typed@contoh.id", false);
        const bounced = nextPhone();
        await addEmail(await member(bounced), "bounced@contoh.id", true);
        await suppressAddress(crm, MERCHANT, "bounced@contoh.id", "hard_bounce", null, NOON);
        const mailbox = new FakeMessageSender({ channels: ["email"] });
        const sender = new ChannelSender({ whatsapp: refusing, email: mailbox });
        for (const phone of [typed, bounced]) {
          expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, sender, NOON))).toMatchObject({ code: "send_failed" });
        }
        expect(mailbox.sent).toHaveLength(0);
      });

      it("counts toward the same limit per number, so the fallback adds no extra codes", async () => {
        const phone = nextPhone();
        await addEmail(await member(phone), "limit@contoh.id", true);
        const sender = new ChannelSender({ whatsapp: refusing, email: new FakeMessageSender({ channels: ["email"] }) });
        for (let i = 0; i < 3; i++) await identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, sender, minutes(10));
        expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, sender, minutes(10)))).toMatchObject({ code: "rate_limited" });
      });
    });

    it("signs in without a code when the programme does not ask for one, to collect points only (#365)", async () => {
      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: false });
      const phone = nextPhone();
      await member(phone, 300);
      const result = await identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, null, NOON);
      expect(result.state).toBe("signed_in");
      expect(whatsapp.sent).toHaveLength(0);
      const view = await loyaltyView(db, SLUG, TAKEAWAY, result.state === "signed_in" ? result.token : null, false, NOON);
      expect(view).toMatchObject({ session: { verified: false }, canSpend: false, member: null });
    });

    it("shows nothing to an unverified session once the programme asks for verification", async () => {
      const phone = nextPhone();
      await member(phone, 200);
      const session = await startGuestSession(crm, { merchantId: MERCHANT, phone, verified: false, now: NOON, rewardOnSale: null });
      expect(await loyaltyView(db, SLUG, TAKEAWAY, session.token, true, NOON)).toMatchObject({ session: { verified: false }, member: null });
      expect(await loyaltyView(db, SLUG, TAKEAWAY, "svg_not-a-real-token", true, NOON)).toMatchObject({ session: null, member: null });
    });
  });

  describe("points, tier, vouchers and rewards", () => {
    it("shows the member's balance, tier, and only the vouchers and rewards that work at this store", async () => {
      const phone = nextPhone();
      const customerId = await member(phone, 250);
      const here = await personalVoucher(customerId, { name: "Voucher Tebet", storeIds: [STORE] });
      await personalVoucher(customerId, { name: "Voucher Blok M", storeIds: [otherStore] });
      const cheap = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah 100 poin", pointsCost: 100 });
      await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah 900 poin", pointsCost: 900 });
      await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah Blok M", pointsCost: 50, storeIds: [otherStore] });
      await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah Gold", pointsCost: 50, minTierRank: 2 });

      const summary = await guestLoyalty(crm, { merchantId: MERCHANT, storeId: STORE, phone, now: NOON, rewardOnSale: ALWAYS_ON_SALE });
      expect(summary).toMatchObject({ active: true, requiresVerification: true });
      expect(summary.member).toMatchObject({ firstName: "Rani", points: 250, pointsValue: 25_000, tier: { name: "Pelanggan", rank: 0 }, nextTier: { name: "Silver", remainingSpend: 1_000_000 } });
      expect(summary.member!.nextExpiry?.points).toBe(250);
      expect(summary.member!.vouchers.map((v) => v.code)).toEqual([here.code]);
      const rewards = Object.fromEntries(summary.member!.rewards.map((r) => [r.name, r.affordable]));
      expect(rewards).toEqual({ "Hadiah 100 poin": true, "Hadiah 900 poin": false });
      expect(summary.member!.rewards.find((r) => r.programId === cheap)?.pointsCost).toBe(100);

      // Other merchants' members are not found by the same number.
      const otherMerchant = (await db.insertInto("merchants").values({ name: "Kopi Lain", slug: "kopi-lain" }).returning("id").executeTakeFirstOrThrow()).id;
      expect((await guestLoyalty(crm, { merchantId: otherMerchant, storeId: STORE, phone, now: NOON, rewardOnSale: ALWAYS_ON_SALE })).member).toBeNull();
    });

    it("buys a reward once per tap, however often the tap is repeated", async () => {
      const phone = nextPhone();
      const customerId = await member(phone, 250);
      const programId = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah 100", pointsCost: 100, perCustomerLimit: 5 });
      const token = await signIn(phone);
      const key = randomUUID();
      const ip = nextIp();
      const [a, b] = await Promise.all([
        redeemGuestReward(db, SLUG, TAKEAWAY, token, { programId, idempotencyKey: key, ip }, NOON),
        redeemGuestReward(db, SLUG, TAKEAWAY, token, { programId, idempotencyKey: key, ip }, NOON),
      ]);
      expect(a.code).toBe(b.code);
      expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
      const view = await loyaltyView(db, SLUG, TAKEAWAY, token, true, NOON);
      expect(view.member?.points).toBe(150);
      expect(await db.selectFrom("crm_vouchers").select("id").where("customer_id", "=", customerId).where("reason", "=", "reward").execute()).toHaveLength(1);
      // A new tap buys another one.
      await redeemGuestReward(db, SLUG, TAKEAWAY, token, { programId, idempotencyKey: randomUUID(), ip }, NOON);
      expect((await loyaltyView(db, SLUG, TAKEAWAY, token, true, NOON)).member?.points).toBe(50);
    });

    it("refuses rewards for other stores, unverified sessions and missing sessions", async () => {
      const phone = nextPhone();
      await member(phone, 500);
      const elsewhere = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah Blok M saja", pointsCost: 50, storeIds: [otherStore] });
      const token = await signIn(phone);
      expect(await loyaltyError(redeemGuestReward(db, SLUG, TAKEAWAY, token, { programId: elsewhere, idempotencyKey: randomUUID(), ip: nextIp() }, NOON))).toMatchObject({
        code: "reward_refused",
        details: { reason: "store" },
      });
      await expect(redeemReward(crm, { merchantId: MERCHANT, customerId: (await member(phone))!, programId: elsewhere, storeId: STORE, now: NOON })).rejects.toThrow(/cabang ini/);

      const anywhere = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah semua toko", pointsCost: 50 });
      const unverified = await startGuestSession(crm, { merchantId: MERCHANT, phone, verified: false, now: NOON, rewardOnSale: null });
      expect(await loyaltyError(redeemGuestReward(db, SLUG, TAKEAWAY, unverified.token, { programId: anywhere, idempotencyKey: randomUUID(), ip: nextIp() }, NOON))).toMatchObject({
        code: "verification_required",
      });
      expect(await loyaltyError(redeemGuestReward(db, SLUG, TAKEAWAY, null, { programId: anywhere, idempotencyKey: randomUUID(), ip: nextIp() }, NOON))).toMatchObject({ code: "not_signed_in" });
    });
  });

  describe("spending always needs a number verified by WhatsApp code (#145 blocker 2, PM decision 18 Oct 2026)", () => {
    /** The programme lets a typed number in, to collect points only (#365). */
    async function typedNumber(phone: string) {
      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: false });
      const signed = await identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, whatsapp, NOON);
      expect(signed.state).toBe("signed_in");
      return signed.state === "signed_in" ? signed.token : "";
    }

    /** A typed number asks for a code to its own number and enters it ("Kirim kode WhatsApp"). */
    async function verifyTyped(token: string, now = NOON): Promise<string> {
      const sent = await identifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, verify: true, token, ip: nextIp() }, whatsapp, now);
      expect(sent.state).toBe("code_sent");
      return (await verifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, token, code: whatsapp.sent.at(-1)!.otp!.code, ip: nextIp() }, now)).token;
    }

    it("refuses a reward bought with points from a typed number, whatever the Studio switch says", async () => {
      // The issue's case: B types A's number on another phone and spends A's points.
      const phone = nextPhone();
      await member(phone, 500);
      const reward = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah 50 poin", pointsCost: 50 });
      const token = await typedNumber(phone);
      expect(await loyaltyError(redeemGuestReward(db, SLUG, TAKEAWAY, token, { programId: reward, idempotencyKey: randomUUID(), ip: nextIp() }, NOON))).toMatchObject({
        code: "verification_required",
      });
      const ledger = await db.selectFrom("crm_point_transactions as t").innerJoin("crm_customers as c", "c.id", "t.customer_id").select("t.kind").where("c.merchant_id", "=", MERCHANT).where("t.kind", "=", "redeem").where("c.id", "=", (await member(phone))!).execute();
      expect(ledger).toEqual([]);
      // Nor is the balance shown to a typed number (#365).
      expect(await loyaltyView(db, SLUG, TAKEAWAY, token, true, NOON)).toMatchObject({ session: { verified: false }, canSpend: false, member: null });
    });

    it("refuses a personal voucher at checkout from a typed number, in the quote and the order", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      const { code } = await personalVoucher(customerId);
      const token = await typedNumber(phone);
      const items = order([{ dish: "Croissant" }], 0).items;
      const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode: code }, NOON, token);
      expect(quote).toMatchObject({ discount: null, grandTotal: 30_000, voucherError: { code: "verification_required" } });
      expect(await orderError(placeGuestOrder(db, SLUG, TAKEAWAY, order([{ dish: "Croissant" }], 20_000, { voucherCode: code }), NOON, { memberToken: token }))).toMatchObject({
        code: "voucher_unavailable",
        details: { reason: "verification_required" },
      });
      expect((await db.selectFrom("crm_vouchers").select("status").where("code", "=", code).executeTakeFirstOrThrow()).status).toBe("active");
    });

    it("refuses a shared code from a typed number too: its tier and per-guest checks would tell the number's history (#365)", async () => {
      const phone = nextPhone();
      await member(phone);
      const shared = `BERSAMA${phoneSeq}`;
      await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Kode bersama", sharedCode: shared, perCustomerLimit: 1 });
      const token = await typedNumber(phone);
      const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items: order([{ dish: "Croissant" }], 0).items, voucherCode: shared }, NOON, token);
      expect(quote).toMatchObject({ discount: null, grandTotal: 30_000, voucherError: { code: "verification_required" } });
      // The same number, verified, takes it.
      const verified = await verifyTyped(token);
      const priced = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items: order([{ dish: "Croissant" }], 0).items, voucherCode: shared }, NOON, verified);
      expect(priced).toMatchObject({ voucherError: null, grandTotal: 20_000 });
    });

    it("lets a typed number verify by code to spend, with the switch off", async () => {
      const phone = nextPhone();
      await member(phone, 500);
      const reward = await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah 60 poin", pointsCost: 60 });
      const token = await typedNumber(phone);
      // A number typed alongside `verify` is ignored: the code still goes to the session's own number (#324 review).
      // A minute earlier: two codes at the same instant tie on created_at and verifyOtp's id tie-break could pick the replaced one.
      const other = nextPhone();
      await identifyGuest(db, SLUG, TAKEAWAY, { phone: other, verify: true, token, ip: nextIp() }, whatsapp, new Date(NOON.getTime() - 60_000));
      expect(whatsapp.sent.at(-1)!.to).toBe(phone);
      expect(whatsapp.sent.some((m) => m.to === other)).toBe(false);
      // "Verifikasi untuk pakai poin": the code goes to the session's own number; nothing else can be asked for.
      const sent = await identifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, verify: true, token, ip: nextIp() }, whatsapp, NOON);
      expect(sent).toMatchObject({ state: "code_sent" });
      expect(whatsapp.sent.at(-1)!.to).toBe(phone);
      const verified = await verifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, token, code: whatsapp.sent.at(-1)!.otp!.code, ip: nextIp() }, NOON);
      expect(await loyaltyView(db, SLUG, TAKEAWAY, verified.token, true, NOON)).toMatchObject({ session: { verified: true }, canSpend: true });
      const bought = await redeemGuestReward(db, SLUG, TAKEAWAY, verified.token, { programId: reward, idempotencyKey: randomUUID(), ip: nextIp() }, NOON);
      expect(bought.pointsSpent).toBe(60);
      // Without a session there is no number to send a code to.
      expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, verify: true, token: null, ip: nextIp() }, whatsapp, NOON))).toMatchObject({ code: "not_signed_in" });
    });

    it("keeps collecting points without WhatsApp, and says spending is not on yet", async () => {
      const phone = nextPhone();
      await member(phone, 300);
      const token = await typedNumber(phone);
      const view = await loyaltyView(db, SLUG, TAKEAWAY, token, false, NOON);
      expect(view).toMatchObject({ available: true, verificationAvailable: false, canSpend: false, member: null });
      expect(await loyaltyError(identifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, verify: true, token, ip: nextIp() }, null, NOON))).toMatchObject({ code: "verification_unavailable" });
    });
  });

  describe("a number without a WhatsApp code only collects points (#365, PM rule of 19 Oct 2026)", () => {
    async function typedNumber(phone: string) {
      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: false });
      const signed = await identifyGuest(db, SLUG, TAKEAWAY, { phone, ip: nextIp() }, whatsapp, NOON);
      expect(signed.state).toBe("signed_in");
      return signed.state === "signed_in" ? signed.token : "";
    }

    /** What each loyalty route answers for this browser, the way the route calls it. */
    async function everyAnswer(token: string, voucherCode: string) {
      const items = order([{ dish: "Croissant" }], 0).items;
      return {
        // GET /loyalty, and the `loyalty` of POST /loyalty/identify (with and without a WhatsApp sender).
        viewWithSender: await loyaltyView(db, SLUG, TAKEAWAY, token, true, NOON),
        viewWithoutSender: await loyaltyView(db, SLUG, TAKEAWAY, token, false, NOON),
        // POST /loyalty/rewards
        reward: await loyaltyError(redeemGuestReward(db, SLUG, TAKEAWAY, token, { programId: randomUUID(), idempotencyKey: randomUUID(), ip: nextIp() }, NOON)),
        // POST /orders/quote with a voucher, and POST /orders
        quote: await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode }, NOON, token),
        place: await orderError(placeGuestOrder(db, SLUG, TAKEAWAY, order([{ dish: "Croissant" }], 20_000, { voucherCode }), NOON, { memberToken: token })),
      };
    }

    /** The parts of the answers a caller can read, with the masked number taken out. */
    const readable = (answers: Awaited<ReturnType<typeof everyAnswer>>) => ({
      viewWithSender: { ...answers.viewWithSender, session: { ...answers.viewWithSender.session, phone: "masked" } },
      viewWithoutSender: { ...answers.viewWithoutSender, session: { ...answers.viewWithoutSender.session, phone: "masked" } },
      reward: { code: answers.reward.code, message: answers.reward.message, details: answers.reward.details },
      quote: { discount: answers.quote.discount, grandTotal: answers.quote.grandTotal, voucherError: answers.quote.voucherError },
      place: { code: answers.place.code, message: answers.place.message, details: answers.place.details },
    });

    it("answers no balance, tier, vouchers or rewards from any endpoint, and the same for a member and a stranger", async () => {
      const memberPhone = nextPhone();
      const customerId = await member(memberPhone, 500);
      const { code } = await personalVoucher(customerId, { name: "Voucher Rani" });
      await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Hadiah 50 poin", pointsCost: 50 });
      const memberAnswers = await everyAnswer(await typedNumber(memberPhone), code);
      const strangerAnswers = await everyAnswer(await typedNumber(nextPhone()), code);

      expect(memberAnswers.viewWithSender).toMatchObject({ available: true, session: { verified: false }, canSpend: false, member: null });
      expect(memberAnswers.viewWithoutSender).toMatchObject({ available: true, session: { verified: false }, canSpend: false, member: null });
      expect(memberAnswers.reward.code).toBe("verification_required");
      expect(memberAnswers.quote).toMatchObject({ discount: null, grandTotal: 30_000, voucherError: { code: "verification_required" } });
      expect(memberAnswers.place).toMatchObject({ code: "voucher_unavailable", details: { reason: "verification_required" } });
      // Nothing in any answer tells that the first number has an account.
      expect(readable(memberAnswers)).toEqual(readable(strangerAnswers));
      expect(JSON.stringify(memberAnswers)).not.toContain("Rani");
    });

    it("does not look the member up for a typed number, so the answer takes the same time for anyone", async () => {
      const phone = nextPhone();
      await member(phone, 500);
      const queries: string[] = [];
      const logged = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 2 }) }), log: (event) => void queries.push(event.query.sql) });
      try {
        await saveProgram(crmDb(logged), MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: false });
        queries.length = 0;
        const signed = await identifyGuest(logged, SLUG, TAKEAWAY, { phone, ip: nextIp() }, whatsapp, NOON);
        const token = signed.state === "signed_in" ? signed.token : null;
        await loyaltyView(logged, SLUG, TAKEAWAY, token, true, NOON);
        await quoteGuestOrder(logged, SLUG, TAKEAWAY, { channel: "takeaway", items: order([{ dish: "Croissant" }], 0).items, voucherCode: "APAPUN" }, NOON, token);
      } finally {
        await logged.destroy();
      }
      expect(queries.length).toBeGreaterThan(0);
      for (const table of ["crm_identities", "crm_customers", "crm_vouchers", "crm_voucher_redemptions", "crm_point_transactions"]) {
        expect(queries.filter((query) => query.includes(`"${table}"`))).toEqual([]);
      }
    });

    it("shows a verified number its balance, tier and vouchers", async () => {
      const phone = nextPhone();
      const customerId = await member(phone, 500);
      const { code } = await personalVoucher(customerId, { name: "Voucher Rani" });
      const token = await typedNumber(phone);
      await identifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, verify: true, token, ip: nextIp() }, whatsapp, NOON);
      const verified = await verifyGuest(db, SLUG, TAKEAWAY, { phone: undefined, token, code: whatsapp.sent.at(-1)!.otp!.code, ip: nextIp() }, NOON);
      const view = await loyaltyView(db, SLUG, TAKEAWAY, verified.token, true, NOON);
      expect(view).toMatchObject({ session: { verified: true }, canSpend: true, member: { firstName: "Rani", points: 500, tier: { name: "Pelanggan" } } });
      expect(view.member!.vouchers.map((voucher) => voucher.code)).toEqual([code]);
      // Without a WhatsApp sender the verified session still sees it: the code was checked when it was given.
      expect((await loyaltyView(db, SLUG, TAKEAWAY, verified.token, false, NOON)).member).toMatchObject({ points: 500 });
      const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items: order([{ dish: "Croissant" }], 0).items, voucherCode: code }, NOON, verified.token);
      expect(quote).toMatchObject({ voucherError: null, grandTotal: 20_000 });
    });
  });

  describe("vouchers at checkout", () => {
    it("prices the voucher on the server, keeps it on the order and holds it until the counter is paid (QA C1 on #607)", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      const { code } = await personalVoucher(customerId, { name: "Potongan 10rb" });
      const token = await signIn(phone);

      const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items: order([{ dish: "Kopi Susu", qty: 2 }], 0).items, voucherCode: code.toLowerCase() }, NOON, token);
      expect(quote).toMatchObject({ subtotal: 50_000, discount: { code, name: "Potongan 10rb", amount: 10_000 }, voucherError: null, grandTotal: 40_000 });

      const placed = await placeGuestOrder(db, SLUG, TAKEAWAY, order([{ dish: "Kopi Susu", qty: 2 }], 40_000, { voucherCode: code }), NOON, { memberToken: token });
      expect(placed.created).toBe(true);
      expect(placed.order).toMatchObject({ subtotal: 50_000, discountTotal: 10_000, grandTotal: 40_000, discounts: [{ name: "Potongan 10rb", code, amount: 10_000 }] });
      const saved = await db.selectFrom("orders").select(["customer_phone", "discount_total"]).where("id", "=", placed.order.id).executeTakeFirstOrThrow();
      expect(saved).toMatchObject({ customer_phone: phone });
      const redemption = await db
        .selectFrom("order_discounts as d")
        .innerJoin("crm_voucher_redemptions as r", "r.id", "d.crm_voucher_redemption_id")
        .select(["r.id", "r.status", "r.discount_amount", "r.merchant_id", "r.customer_id", "r.hold_expires_at"])
        .where("d.order_id", "=", placed.order.id)
        .executeTakeFirstOrThrow();
      // `pay_at_counter` is where the guest pays, not a payment: held until Counter takes the money, for the
      // store's payment timeout plus a business day at most. It was committed here before (QA C1 on #607).
      expect(redemption).toMatchObject({ status: "held", merchant_id: MERCHANT, customer_id: customerId });
      expect(Number(redemption.discount_amount)).toBe(10_000);
      const timeout = (await db.selectFrom("effective_store_settings").select("payment_timeout_min").where("store_id", "=", STORE).executeTakeFirstOrThrow()).payment_timeout_min ?? 15;
      expect(redemption.hold_expires_at!.getTime() - NOON.getTime()).toBe((timeout + 24 * 60) * 60_000);
      expect((await db.selectFrom("crm_vouchers").select("status").where("code", "=", code).executeTakeFirstOrThrow()).status).toBe("active");
      // The CRM relay leaves it held: the order is not paid.
      expect((await runCrmTick(db, minutes(1))).relay.failed).toBe(0);
      expect((await db.selectFrom("crm_voucher_redemptions").select("status").where("id", "=", redemption.id).executeTakeFirstOrThrow()).status).toBe("held");

      // Held by this order: the next quote shows why it does not apply, and an order with it is refused.
      const again = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items: order([{ dish: "Kopi Susu" }], 0).items, voucherCode: code }, NOON, token);
      expect(again).toMatchObject({ discount: null, grandTotal: 25_000 });
      expect(again.voucherError).not.toBeNull();
      expect(await orderError(placeGuestOrder(db, SLUG, TAKEAWAY, order([{ dish: "Kopi Susu" }], 25_000, { voucherCode: code }), NOON, { memberToken: token }))).toMatchObject({ code: "voucher_unavailable" });
    });

    it("commits at once a voucher that leaves nothing to pay: an Rp0 order is paid in full (QA C1 on #607)", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      const { code } = await personalVoucher(customerId, { name: "Gratis semua", value: 100_000 });
      const token = await signIn(phone);
      const placed = await placeGuestOrder(db, SLUG, TAKEAWAY, order([{ dish: "Croissant" }], 0, { voucherCode: code }), NOON, { memberToken: token });
      expect(placed.order).toMatchObject({ grandTotal: 0, discountTotal: 30_000 });
      const redemption = await db
        .selectFrom("order_discounts as d")
        .innerJoin("crm_voucher_redemptions as r", "r.id", "d.crm_voucher_redemption_id")
        .select(["r.status", "r.hold_expires_at"])
        .where("d.order_id", "=", placed.order.id)
        .executeTakeFirstOrThrow();
      expect(redemption).toMatchObject({ status: "committed", hold_expires_at: null });
      expect((await db.selectFrom("crm_vouchers").select("status").where("code", "=", code).executeTakeFirstOrThrow()).status).toBe("used");
    });

    it("needs a signed-in, verified number", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      const { code } = await personalVoucher(customerId);
      const items = order([{ dish: "Croissant" }], 0).items;
      expect((await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode: code }, NOON, null)).voucherError).toMatchObject({ code: "member_required" });
      const unverified = await startGuestSession(crm, { merchantId: MERCHANT, phone, verified: false, now: NOON, rewardOnSale: null });
      expect((await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode: code }, NOON, unverified.token)).voucherError).toMatchObject({ code: "verification_required" });
      // Someone else's personal voucher does not work for a signed-in stranger.
      const stranger = await signIn(nextPhone());
      const refused = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items, voucherCode: code }, NOON, stranger);
      expect(refused.discount).toBeNull();
      expect(refused.voucherError).not.toBeNull();
    });

    it("refuses a voucher meant for another store", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      const { code } = await personalVoucher(customerId, { storeIds: [otherStore] });
      const token = await signIn(phone);
      const quote = await quoteGuestOrder(db, SLUG, TAKEAWAY, { channel: "takeaway", items: order([{ dish: "Croissant" }], 0).items, voucherCode: code }, NOON, token);
      expect(quote).toMatchObject({ discount: null, grandTotal: 30_000 });
      expect(quote.voucherError).not.toBeNull();
      expect(await orderError(placeGuestOrder(db, SLUG, TAKEAWAY, order([{ dish: "Croissant" }], 30_000, { voucherCode: code }), NOON, { memberToken: token }))).toMatchObject({ code: "voucher_unavailable" });
      expect(await db.selectFrom("crm_voucher_redemptions").select("id").where("customer_id", "=", customerId).execute()).toHaveLength(0);
    });

    it("places one order and holds the voucher once when the same checkout is sent twice at once", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      const { code } = await personalVoucher(customerId);
      const token = await signIn(phone);
      const input = order([{ dish: "Croissant" }], 20_000, { voucherCode: code });
      const results = await Promise.all([placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { memberToken: token }), placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { memberToken: token })]);
      expect(results[0].order.id).toBe(results[1].order.id);
      expect(results.map((r) => r.created).sort()).toEqual([false, true]);
      expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", input.idempotencyKey).execute()).toHaveLength(1);
      expect(await db.selectFrom("crm_voucher_redemptions").select("id").where("customer_id", "=", customerId).execute()).toHaveLength(1);
      expect(await db.selectFrom("order_discounts").select("id").where("order_id", "=", results[0].order.id).execute()).toHaveLength(1);
    });

    it("returns the first order to a twin checkout that passed the repeat check before it was saved, instead of refusing its voucher (#529)", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      const { code } = await personalVoucher(customerId);
      const token = await signIn(phone);
      const input = order([{ dish: "Croissant" }], 20_000, { voucherCode: code });
      // The twin finds no order yet, then waits before pricing while the first checkout saves and uses the voucher.
      const gate = pauseNextSessionRead();
      const twin = placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { memberToken: token });
      await gate.atGate;
      const first = await placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { memberToken: token });
      gate.release();
      const replay = await twin;
      expect(first.created).toBe(true);
      expect(replay.created).toBe(false);
      expect(replay.order.id).toBe(first.order.id);
      expect(await db.selectFrom("orders").select("id").where("idempotency_key", "=", input.idempotencyKey).execute()).toHaveLength(1);
      expect(await db.selectFrom("crm_voucher_redemptions").select("id").where("customer_id", "=", customerId).execute()).toHaveLength(1);
      expect(await db.selectFrom("order_discounts").select("id").where("order_id", "=", first.order.id).execute()).toHaveLength(1);
    });

    it("returns the first order to a twin checkout whose price changed after the first was saved, instead of price_changed (#529)", async () => {
      const token = await signIn(nextPhone());
      const category = await db.selectFrom("categories").select("id").where("merchant_id", "=", MERCHANT).where("name", "=", "Kopi").executeTakeFirstOrThrow();
      const roti = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Roti Bakar 529", base_price: 15_000 }).returning("id").executeTakeFirstOrThrow()).id;
      await db.insertInto("category_dishes").values({ category_id: category.id, dish_id: roti, sort_order: 99 }).execute();
      const input = parseGuestOrderInput({ idempotencyKey: randomUUID(), channel: "takeaway", items: [{ dishId: roti, qty: 1, note: null, options: [] }], expectedGrandTotal: 15_000 });
      try {
        const gate = pauseNextSessionRead();
        const twin = placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { memberToken: token });
        await gate.atGate;
        const first = await placeGuestOrder(db, SLUG, TAKEAWAY, input, NOON, { memberToken: token });
        // Studio raises the price before the twin is priced: on its own it would be refused with price_changed.
        await db.updateTable("dishes").set({ base_price: 18_000 }).where("id", "=", roti).execute();
        gate.release();
        const replay = await twin;
        expect(replay).toMatchObject({ created: false });
        expect(replay.order.id).toBe(first.order.id);
        expect(replay.order.grandTotal).toBe(15_000);
        // A new checkout of the same cart is still told the price changed.
        const fresh = { ...input, idempotencyKey: randomUUID() };
        await expect(placeGuestOrder(db, SLUG, TAKEAWAY, fresh, NOON, { memberToken: token })).rejects.toMatchObject({ code: "price_changed" });
      } finally {
        await db.updateTable("dishes").set({ is_active: false }).where("id", "=", roti).execute();
      }
    });

    it("lets only one of two members take the last use of a shared code", async () => {
      await db.updateTable("crm_voucher_programs").set({ is_active: false }).where("shared_code", "=", "KOPIHEMAT").execute();
      await saveVoucherProgram(crm, MERCHANT, null, { ...base, name: "Kopi hemat", sharedCode: "KOPIHEMAT", usageLimit: 1 });
      const phones = [nextPhone(), nextPhone()];
      const tokens = [await signIn(phones[0]), await signIn(phones[1])];
      const outcomes = await Promise.allSettled(
        tokens.map((token) => placeGuestOrder(db, SLUG, TAKEAWAY, order([{ dish: "Croissant" }], 20_000, { voucherCode: "KOPIHEMAT" }), NOON, { memberToken: token })),
      );
      const placed = outcomes.filter((o) => o.status === "fulfilled");
      const refused = outcomes.filter((o): o is PromiseRejectedResult => o.status === "rejected");
      expect(placed).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(refused[0].reason).toBeInstanceOf(GuestOrderError);
      expect(refused[0].reason.code).toBe("voucher_unavailable");
      // The member made on the first order owns the redemption.
      expect(await db.selectFrom("crm_voucher_redemptions as r").innerJoin("crm_voucher_programs as p", "p.id", "r.program_id").select("r.id").where("p.shared_code", "=", "KOPIHEMAT").execute()).toHaveLength(1);
      // The refused order left nothing behind.
      expect(await db.selectFrom("orders").select("id").where("customer_phone", "in", phones).execute()).toHaveLength(1);
    });
  });

  describe("message queue with providers", () => {
    it("sends only the channels the sender has, and keeps the provider log; a final refusal fails at once", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      const waTemplate = await saveTemplate(crm, MERCHANT, null, { name: "Halo WA", channel: "whatsapp", purpose: "transactional", subject: null, body: "Halo {{nama}}", providerTemplateName: null });
      const mailTemplate = await saveTemplate(crm, MERCHANT, null, { name: "Halo email", channel: "email", purpose: "transactional", subject: "Halo", body: "Halo {{nama}}", providerTemplateName: null });
      const insert = (templateId: string, channel: string, to: string) =>
        db
          .insertInto("crm_messages")
          .values({ merchant_id: MERCHANT, customer_id: customerId, template_id: templateId, channel, purpose: "transactional", dedupe_key: randomUUID(), to_address: to, body: "Halo Rani", send_after: NOON })
          .returning("id")
          .executeTakeFirstOrThrow();
      const wa = await insert(waTemplate, "whatsapp", phone);
      const mail = await insert(mailTemplate, "email", "rani@contoh.test");

      const log = { provider: "resend", request: { method: "POST", url: "https://api.resend.com/emails", headers: { authorization: "[redacted]" }, body: {} }, response: { status: 422, body: { message: "bad" } }, at: NOON.toISOString() };
      const emailOnly: MessageSender = { channels: ["email"], send: async () => Promise.reject(new ProviderError("Email provider refused the message: bad", false, log, 422)) };
      expect(await dispatchDueMessages(crm, emailOnly, minutes(1))).toEqual({ sent: 0, failed: 1, waiting: 0 });
      const failed = await db.selectFrom("crm_messages").select(["status", "attempts", "provider_log"]).where("id", "=", mail.id).executeTakeFirstOrThrow();
      expect(failed).toMatchObject({ status: "failed", attempts: 1, provider_log: log });
      expect((await db.selectFrom("crm_messages").select("status").where("id", "=", wa.id).executeTakeFirstOrThrow()).status).toBe("queued");

      const sentLog = { ...log, provider: "whatsapp_cloud", response: { status: 200, body: { messages: [{ id: "wamid.9" }] } } };
      const waOnly: MessageSender = { channels: ["whatsapp"], send: async () => ({ providerMessageId: "wamid.9", log: sentLog }) };
      expect(await dispatchDueMessages(crm, waOnly, minutes(2))).toEqual({ sent: 1, failed: 0, waiting: 0 });
      expect(await db.selectFrom("crm_messages").select(["status", "provider_message_id", "provider_log"]).where("id", "=", wa.id).executeTakeFirstOrThrow()).toMatchObject({
        status: "sent",
        provider_message_id: "wamid.9",
        provider_log: sentLog,
      });
    });

  });

  describe("the optional email in Poin saya (#630, ADR-080)", () => {
    const env = { SITE_URL: "https://servana.example.id", CRM_UNSUBSCRIBE_SECRET: "uji-rahasia-tanda-tangan-crm-630-panjangnya-cukup" };
    const mailbox = new FakeMessageSender({ channels: ["email"] });
    const linkOf = () => /(seo_[A-Za-z0-9_-]{43})/.exec(mailbox.sent.at(-1)!.body)![1];
    /** The request, then the send job the route runs after its answer (ADR-080). */
    const ask = async (token: string, email: unknown, promo: unknown, now = NOON, sender: MessageSender | null = mailbox, envFor: Record<string, string> = env) => {
      const answer = await requestGuestEmail(db, SLUG, TAKEAWAY, token, { email, promo, ip: nextIp() }, sender, now, envFor);
      await sendDueEmailConfirmations(db, sender, now, envFor);
      return answer;
    };
    const view = (token: string, now = NOON) => loyaltyView(db, SLUG, TAKEAWAY, token, true, now, true);

    it("is offered only to a verified member, and only where a confirmation email can go", async () => {
      const phone = nextPhone();
      await member(phone);
      const token = await signIn(phone);
      expect((await view(token)).email).toEqual({ status: "none", address: null });
      expect((await loyaltyView(db, SLUG, TAKEAWAY, token, true, NOON, false)).email).toBeNull();
      // A number without a member yet, and a number signed in without a code, get no email field.
      const stranger = await signIn(nextPhone());
      expect((await view(stranger)).email).toBeNull();
      expect(await loyaltyError(ask(stranger, "baru@contoh.id", true))).toMatchObject({ code: "not_found" });
      await saveProgram(crm, MERCHANT, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: false });
      const typed = nextPhone();
      await member(typed);
      const unverified = await identifyGuest(db, SLUG, TAKEAWAY, { phone: typed, ip: nextIp() }, whatsapp, NOON);
      if (unverified.state !== "signed_in") throw new Error("expected a session without a code");
      expect((await view(unverified.token)).email).toBeNull();
      expect(await loyaltyError(ask(unverified.token, "rani@contoh.id", true))).toMatchObject({ code: "verification_required" });
      // No email sender, or no https page for the link.
      expect(await loyaltyError(ask(token, "rani@contoh.id", true, NOON, whatsapp))).toMatchObject({ code: "email_unavailable" });
      expect(await loyaltyError(ask(token, "rani@contoh.id", true, NOON, mailbox, { ...env, SITE_URL: "http://servana.example.id" }))).toMatchObject({ code: "email_unavailable" });
      // Nor without the secret the link's token is signed with.
      expect(await loyaltyError(ask(token, "rani@contoh.id", true, NOON, mailbox, { SITE_URL: env.SITE_URL }))).toMatchObject({ code: "email_unavailable" });
    });

    it("validates the email and the promo box at the boundary", async () => {
      const phone = nextPhone();
      await member(phone);
      const token = await signIn(phone);
      for (const email of ["", "bukan-email", "a@b", "x@y..id", "<b>x</b>@b.id", 42, null, `${"a".repeat(250)}@contoh.id`]) {
        expect(await loyaltyError(ask(token, email, false))).toMatchObject({ code: "invalid_input", details: { field: "email" } });
      }
      for (const promo of ["true", 1, null, undefined]) {
        expect(await loyaltyError(ask(token, "rani@contoh.id", promo))).toMatchObject({ code: "invalid_input", details: { field: "promo" } });
      }
    });

    it("asks for a confirmation, shows it waiting, and turns promos on only after the press; WhatsApp consent stays", async () => {
      const phone = nextPhone();
      const customerId = await member(phone);
      await recordConsent(crm, MERCHANT, customerId, "whatsapp", false, "checkout", null, NOON);
      const token = await signIn(phone);
      // The answer never waits on the provider: nothing is sent until the job runs after it.
      const sentBefore = mailbox.sent.length;
      const answer = await requestGuestEmail(db, SLUG, TAKEAWAY, token, { email: "  Rani.Putri@Contoh.ID ", promo: true, ip: nextIp() }, mailbox, NOON, env);
      expect(mailbox.sent).toHaveLength(sentBefore);
      expect(answer.address).toBe("ra***@contoh.id");
      await sendDueEmailConfirmations(db, mailbox, NOON, env);
      expect(mailbox.sent.at(-1)!.to).toBe("rani.putri@contoh.id");
      expect((await view(token)).email).toEqual({ status: "pending", address: "ra***@contoh.id", wantsPromo: true });
      expect(await confirmEmailOptIn(crm, linkOf(), minutes(5))).toMatchObject({ state: "confirmed" });
      expect((await view(token, minutes(6))).email).toEqual({ status: "promo", address: "ra***@contoh.id" });
      await stopGuestEmailPromo(db, SLUG, TAKEAWAY, token, nextIp(), minutes(7));
      expect((await view(token, minutes(8))).email).toEqual({ status: "no_promo", address: "ra***@contoh.id" });
      // The stop is recorded as Poin saya's, not as an unsubscribe link (Hermes on #649).
      const emailConsent = await db.selectFrom("crm_consents").select(["granted", "source"]).where("customer_id", "=", customerId).where("channel", "=", "email").orderBy("id").execute();
      expect(emailConsent).toEqual([
        { granted: true, source: "email_confirm" },
        { granted: false, source: "poin_saya" },
      ]);
      const whatsappConsent = await db.selectFrom("crm_consents").select(["granted", "source"]).where("customer_id", "=", customerId).where("channel", "=", "whatsapp").execute();
      expect(whatsappConsent).toEqual([{ granted: false, source: "checkout" }]);
    });

    it("says a waiting link was asked without promos, so Poin saya does not promise them (#665)", async () => {
      const phone = nextPhone();
      await member(phone);
      const token = await signIn(phone);
      await ask(token, "tanpa.promo@contoh.id", false);
      expect((await view(token)).email).toEqual({ status: "pending", address: "ta***@contoh.id", wantsPromo: false });
    });

    it("answers another member's address exactly like a free one", async () => {
      const ownerPhone = nextPhone();
      await member(ownerPhone);
      const ownerToken = await signIn(ownerPhone);
      await ask(ownerToken, "dipakai@contoh.id", true);
      await confirmEmailOptIn(crm, linkOf(), minutes(1));
      const phone = nextPhone();
      await member(phone);
      const token = await signIn(phone);
      const sent = mailbox.sent.length;
      const taken = await ask(token, "dipakai@contoh.id", true, minutes(2));
      const free = await ask(token, "bebas@contoh.id", true, minutes(3));
      expect(Object.keys(taken)).toEqual(Object.keys(free));
      expect(taken.address).toBe("di***@contoh.id");
      expect(mailbox.sent).toHaveLength(sent + 1);
      expect((await view(token, minutes(2))).email?.status).toBe("pending");
    });

    it("limits confirmation requests per number", async () => {
      const phone = nextPhone();
      await member(phone);
      const token = await signIn(phone);
      for (let i = 0; i < 5; i++) await ask(token, `coba${i}@contoh.id`, i % 2 === 0, minutes(i));
      expect(await loyaltyError(ask(token, "coba9@contoh.id", true, minutes(6)))).toMatchObject({ code: "rate_limited" });
      expect(await ask(token, "coba9@contoh.id", true, minutes(70))).toMatchObject({ address: "co***@contoh.id" });
    });
  });
});

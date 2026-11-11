import "server-only";
import type { Kysely } from "kysely";
import { isEmailAddress, normalizePhone } from "@/lib/contact";
import type { DB } from "@/server/db/types";
import { maskEmail, maskPhone, normalizeEmail } from "@/server/crm/contact";
import { dispatchEmailOptIns, emailOptInStatus, requestEmailOptIn, stopEmailPromo } from "@/server/crm/email-optin";
import { emailPublicBaseUrl } from "@/server/crm/email-envelope";
import { unsubscribeSecret } from "@/server/crm/unsubscribe-token";
import { crmDb, inTransaction } from "@/server/crm/db";
import { recordWhatsAppOutcome, type WhatsAppGuard } from "@/server/crm/wa-sender-state";
import { CrmError } from "@/server/crm/errors";
import {
  createOtp,
  endGuestSession,
  guestLoyalty,
  memberIdForPhone,
  readGuestSession,
  recordOtpSend,
  startGuestSession,
  verifiedEmailForPhone,
  verifyOtp,
  type GuestLoyalty,
  type GuestSession,
} from "@/server/crm/guest";
import { PROGRAM_DEFAULTS, readSavedProgram } from "@/server/crm/program";
import { ProviderError, type MessageSender } from "@/server/crm/sender";
import { ERASED_NUMBER_MESSAGE, isPhoneErased, revokePhoneErased } from "@/server/crm/erased-identities";
import { identifyCustomer, recordConsent } from "@/server/crm/customers";
import { redeemReward } from "@/server/crm/vouchers";
import { issueMemberToken } from "@/server/crm/members";
import { loadEmailSender, loadSenderNames, loadTestList, stampRewardOnSale } from "@/server/crm-bridge";
import { senderNameFor } from "@/server/crm/sender-names";
import { consumeRate } from "@/server/limits";
import { chooseSender } from "@/server/whatsapp/choose-sender";
import type { EntryRequest } from "./menu";
import { findEntry, findMerchant, GuestOrderError } from "./place";

/*
 * Guest loyalty in Servana Order (ADR-035): the ordering side of CRM's guest functions. It resolves the
 * merchant and store from the link the guest scanned, applies the rate limits, and keeps the guest
 * session in a cookie. CRM decides everything about points, vouchers and codes.
 */

/** Cookie with the guest session token, scoped to one merchant's pages like the entry cookie. */
export const MEMBER_COOKIE = "servana_member";

export type GuestLoyaltyErrorCode =
  | "invalid_input"
  | "not_found"
  | "program_inactive"
  | "verification_unavailable"
  | "verification_required"
  | "not_signed_in"
  | "code_wrong"
  | "code_expired"
  | "code_too_many"
  | "send_failed"
  | "reward_refused"
  | "email_unavailable"
  | "rate_limited";

const STATUS: Record<GuestLoyaltyErrorCode, number> = {
  invalid_input: 400,
  not_found: 404,
  program_inactive: 409,
  verification_unavailable: 409,
  verification_required: 403,
  not_signed_in: 401,
  code_wrong: 422,
  code_expired: 410,
  code_too_many: 429,
  send_failed: 502,
  reward_refused: 409,
  email_unavailable: 409,
  rate_limited: 429,
};

export class GuestLoyaltyError extends Error {
  constructor(
    readonly code: GuestLoyaltyErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "GuestLoyaltyError";
  }

  get status(): number {
    return STATUS[this.code];
  }
}

/**
 * What the loyalty sheet shows. `member` is null until the guest is signed in with a number verified by
 * WhatsApp code, or when the number has no member yet (#365).
 */
export interface GuestLoyaltyView {
  /** The merchant saved an active points programme in Studio. */
  active: boolean;
  requiresVerification: boolean;
  /** Whether a code can be sent right now (a WhatsApp sender is set up). */
  verificationAvailable: boolean;
  /**
   * Whether guests are offered points at all: an active programme, and a way to verify the number when
   * it asks for one. Without it Servana Order shows no points button and no voucher field.
   */
  available: boolean;
  session: { phone: string; verified: boolean } | null;
  /**
   * Whether this browser may spend points and vouchers: only a number verified by WhatsApp code,
   * whatever the Studio switch says (#145, ADR-064). The switch only decides whether signing in to
   * "Poin saya" needs a code too (ADR-067, corrected in #435).
   */
  canSpend: boolean;
  member: GuestLoyalty["member"];
  /** A verified number whose data was erased at this merchant: the sheet offers "Daftar lagi" (#748). Never set for an unverified session. */
  erased: boolean;
  /** Stamp mode (#405) shows a card of `stampsPerCard` circles and says stempel. */
  mode: GuestLoyalty["mode"];
  stampsPerCard: number;
  /**
   * The optional email of a verified member (#630, ADR-080), masked; null when the sheet offers none
   * (no verified member, or email cannot be sent here). `pending` waits for the confirmation link.
   */
  email: GuestEmail | null;
}

interface GuestEmail {
  status: "none" | "pending" | "promo" | "no_promo";
  address: string | null;
  /** Only on `pending`: whether the promo box was ticked for the link still to open (#665). */
  wantsPromo?: boolean;
}

/** Whether a confirmation email can go: an email sender (live, or the development fake) and an https page for its link. */
export function emailOptInAvailable(sender: MessageSender | null, env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(sender?.channels.includes("email") && emailPublicBaseUrl(env) && unsubscribeSecret(env));
}

async function place(db: Kysely<DB>, merchantSlug: string, entryRequest: EntryRequest) {
  try {
    const merchant = await findMerchant(db, merchantSlug);
    const entry = await findEntry(db, merchant.id, entryRequest);
    return { merchantId: merchant.id, storeId: entry.storeId };
  } catch (error) {
    if (error instanceof GuestOrderError) throw new GuestLoyaltyError("not_found", error.message);
    throw error;
  }
}

function phoneOf(value: unknown): string {
  const phone = typeof value === "string" && value.length <= 20 ? normalizePhone(value) : null;
  if (!phone) throw new GuestLoyaltyError("invalid_input", "Nomor HP belum benar.", { field: "phone" });
  return phone;
}

async function limit(db: Kysely<DB>, kind: Parameters<typeof consumeRate>[1], subject: string, now: Date, message: string) {
  if (!(await consumeRate(db, kind, subject, undefined, now))) throw new GuestLoyaltyError("rate_limited", message);
}

/**
 * The loyalty sheet for this browser. Only a number verified by WhatsApp code sees its points, tier,
 * vouchers and rewards (#365, PM rule of 19 Oct 2026). A number typed without a code only collects
 * points: its view has no member, and the member is not even looked up, so the answer has the same shape
 * and work for a member and a stranger.
 */
export async function loyaltyView(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  token: string | null | undefined,
  verificationAvailable: boolean,
  now: Date = new Date(),
  /** Whether the sheet offers the email field (`emailOptInAvailable`). */
  emailAvailable = false,
): Promise<GuestLoyaltyView> {
  const { merchantId, storeId } = await place(db, merchantSlug, entryRequest);
  const crm = crmDb(db);
  const program = await readSavedProgram(crm, merchantId);
  const active = Boolean(program?.isActive);
  const requiresVerification = program?.redeemRequiresVerified ?? PROGRAM_DEFAULTS.redeemRequiresVerified;
  const available = active && (!requiresVerification || verificationAvailable);
  const base = {
    active,
    requiresVerification,
    verificationAvailable,
    available,
    canSpend: false,
    erased: false,
    mode: program?.mode ?? PROGRAM_DEFAULTS.mode,
    stampsPerCard: program?.stampsPerCard ?? PROGRAM_DEFAULTS.stampsPerCard,
  };
  if (!available) return { ...base, session: null, member: null, email: null };
  const session = await readGuestSession(crm, merchantId, token, now);
  if (!session) return { ...base, session: null, member: null, email: null };
  const view = { phone: maskPhone(session.phone), verified: session.verified };
  if (!session.verified) return { ...base, session: view, member: null, email: null };
  const loyalty = await guestLoyalty(crm, { merchantId, storeId, phone: session.phone, now, rewardOnSale: stampRewardOnSale(db, merchantId, storeId) });
  const customerId = emailAvailable && loyalty.member ? await memberIdForPhone(crm, merchantId, session.phone) : null;
  const erased = !loyalty.member && (await isPhoneErased(crm, merchantId, session.phone));
  return { ...base, canSpend: true, erased, session: view, member: loyalty.member, email: customerId ? await guestEmail(crm, merchantId, customerId, now) : null };
}

/** The member's email as Poin saya shows it: a link still to open wins, then promos on, then an address without promos. */
async function guestEmail(crm: ReturnType<typeof crmDb>, merchantId: string, customerId: string, now: Date): Promise<GuestEmail> {
  const status = await emailOptInStatus(crm, merchantId, customerId, now);
  if (status.pending && !status.pending.expired) return { status: "pending", address: maskEmail(status.pending.address), wantsPromo: status.pending.wantsPromo };
  if (status.promo === "active") return { status: "promo", address: status.address && maskEmail(status.address) };
  return status.address ? { status: "no_promo", address: maskEmail(status.address) } : { status: "none", address: null };
}

/**
 * The email field in Poin saya (#630, ADR-080): a verified member asks for a confirmation link to an
 * address, with the promo box ticked or not. The answer is the same whether the email went or was held
 * back, so it never tells whether the address belongs to someone else.
 */
export async function requestGuestEmail(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  token: string | null | undefined,
  input: { email: unknown; promo: unknown; ip: string },
  sender: MessageSender | null,
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env,
): Promise<{ address: string; expiresAt: Date; merchantId: string }> {
  // The strict check applies where an address is mailed; normalizeEmail keeps the older rule so stored
  // identities still match (Hermes on #649, ADR-080).
  const address = typeof input.email === "string" && input.email.length <= 254 ? normalizeEmail(input.email) : null;
  if (!address || !isEmailAddress(address)) throw new GuestLoyaltyError("invalid_input", "Alamat email belum benar.", { field: "email" });
  if (typeof input.promo !== "boolean") throw new GuestLoyaltyError("invalid_input", "Pilihan promo email tidak valid.", { field: "promo" });
  const { merchantId } = await place(db, merchantSlug, entryRequest);
  await limit(db, "loyalty_ip", input.ip, now, "Terlalu banyak permintaan dari jaringan ini. Coba lagi sebentar lagi.");
  const crm = crmDb(db);
  const session = await requireSession(crm, merchantId, token, now);
  const customerId = await memberIdForPhone(crm, merchantId, session.phone);
  if (!customerId) throw new GuestLoyaltyError("not_found", "Email bisa ditambahkan setelah pesanan pertama dengan nomor ini.");
  const secret = unsubscribeSecret(env);
  if (!secret || !emailOptInAvailable(sender, env)) throw new GuestLoyaltyError("email_unavailable", "Email belum bisa ditambahkan di sini.");
  await limit(db, "email_optin_phone", `${merchantId}:${session.phone}`, now, "Tautan konfirmasi sudah diminta beberapa kali. Coba lagi satu jam lagi.");
  const result = await requestEmailOptIn(
    crm,
    { merchantId, customerId, address, wantsPromo: input.promo, now },
    { secret, testList: () => loadTestList(db, merchantId) },
  );
  return { address: maskEmail(address), expiresAt: result.expiresAt, merchantId };
}

/**
 * Sends the confirmation emails that are due. The email route calls it after its answer has gone (so the
 * answer never waits on the provider), only for that request's merchant, and the CRM tick calls it every
 * minute for every merchant as the fallback.
 */
export function sendDueEmailConfirmations(
  db: Kysely<DB>,
  sender: MessageSender | null,
  now: Date = new Date(),
  env: Record<string, string | undefined> = process.env,
  merchantId?: string,
) {
  return dispatchEmailOptIns(
    crmDb(db),
    { sender, emailSender: (id) => loadEmailSender(db, id, env), baseUrl: emailPublicBaseUrl(env), secret: unsubscribeSecret(env) },
    now,
    { merchantId },
  );
}

/** "Berhenti terima promo email" in Poin saya: the verified member withdraws email promo consent. */
export async function stopGuestEmailPromo(db: Kysely<DB>, merchantSlug: string, entryRequest: EntryRequest, token: string | null | undefined, ip: string, now: Date = new Date()): Promise<void> {
  const { merchantId } = await place(db, merchantSlug, entryRequest);
  await limit(db, "loyalty_ip", ip, now, "Terlalu banyak permintaan dari jaringan ini. Coba lagi sebentar lagi.");
  const crm = crmDb(db);
  const session = await requireSession(crm, merchantId, token, now);
  const customerId = await memberIdForPhone(crm, merchantId, session.phone);
  if (!customerId) throw await noMemberError(crm, merchantId, session.phone);
  await stopEmailPromo(crm, merchantId, customerId, now);
}

/** `via` says where the code went; `email` is the masked address when it went there because WhatsApp could not take it. */
export type IdentifyResult = { state: "code_sent"; phone: string; expiresAt: Date; via: "whatsapp" | "email"; email?: string } | { state: "signed_in"; token: string; expiresAt: Date };

/**
 * A guest types their number. When the programme asks for verification a code goes out by WhatsApp;
 * otherwise the guest is signed in with the number as typed, to collect points only (#365). With
 * `verify`, a guest signed in that way asks for a code to see and spend points: it goes to the
 * session's own number, never to one typed with it. When WhatsApp cannot take the code (no sender, a
 * refusal, a failed send) and the member confirmed an email, the same kind of code (six digits, same
 * lifetime, same attempts, same limits) goes there instead. Only a confirmed address counts.
 */
export async function identifyGuest(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  input: { phone: unknown; ip: string; verify?: unknown; token?: string | null },
  sender: MessageSender | null,
  now: Date = new Date(),
  guard: WhatsAppGuard | null = null,
  env: Record<string, string | undefined> = process.env,
): Promise<IdentifyResult> {
  const shared = guard;
  const verify = input.verify === true;
  const { merchantId, storeId } = await place(db, merchantSlug, entryRequest);
  const crm = crmDb(db);
  const phone = verify ? (await sessionPhone(crm, merchantId, input.token, now)) : phoneOf(input.phone);
  const program = await readSavedProgram(crm, merchantId);
  if (!program?.isActive) throw new GuestLoyaltyError("program_inactive", "Program poin sedang tidak aktif.");
  await limit(db, "loyalty_ip", input.ip, now, "Terlalu banyak permintaan dari jaringan ini. Coba lagi sebentar lagi.");
  if (!program.redeemRequiresVerified && !verify) {
    const session = await startGuestSession(crm, { merchantId, phone, verified: false, now, rewardOnSale: null });
    return { state: "signed_in", ...session };
  }
  const whatsAppReady = Boolean(sender?.channels.includes("whatsapp"));
  const emailTo = sender?.channels.includes("email") ? await verifiedEmailForPhone(crm, merchantId, phone) : null;
  if (!whatsAppReady && !emailTo) {
    throw new GuestLoyaltyError("verification_unavailable", "Verifikasi nomor belum tersedia. Tanyakan poin ke kasir.");
  }
  await limit(db, "otp_send_ip", input.ip, now, "Terlalu banyak permintaan kode dari jaringan ini. Coba lagi sebentar lagi.");
  await limit(db, "otp_send_phone", `${merchantId}:${phone}`, now, "Kode sudah dikirim beberapa kali. Tunggu 15 menit lalu minta lagi.");
  const senderName = senderNameFor(await loadSenderNames(db, merchantId), storeId);
  let failure = new GuestLoyaltyError("verification_unavailable", "Verifikasi nomor belum tersedia. Tanyakan poin ke kasir.");
  if (sender && whatsAppReady) {
    const otp = await createOtp(crm, { merchantId, phone, now });
    // The merchant's own number when it is connected, else Servana's (ADR-091).
    const chosen = await chooseSender(db, { merchantId, purpose: "transactional", kind: "otp", now }, { shared: { sender, guard: shared }, env });
    if (chosen.ok) {
      try {
        const result = await chosen.sender.send({
          id: otp.id,
          channel: "whatsapp",
          to: phone,
          subject: null,
          body: "Kode verifikasi nomor HP",
          providerTemplateName: null,
          // The message names who sends it, as {{cabang}} does in CRM messages (teks-pesan §5).
          otp: { code: otp.code, senderName },
        });
        await recordOtpSend(crm, merchantId, otp.id, { ok: true, providerMessageId: result.providerMessageId, log: result.log }, now);
        // Counted in the number's hour, so a number failing its codes pauses promos (ADR-071).
        if (chosen.guard) await recordWhatsAppOutcome(crm, chosen.guard, "sent", now);
        return { state: "code_sent", phone: maskPhone(phone), expiresAt: otp.expiresAt, via: "whatsapp" };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "send failed";
        await recordOtpSend(crm, merchantId, otp.id, { ok: false, error: reason, log: error instanceof ProviderError ? error.log : undefined }, now);
        if (chosen.guard) await recordWhatsAppOutcome(crm, chosen.guard, "failed", now);
        console.error(`verification code for merchant ${merchantId} was not sent`, reason);
        failure = new GuestLoyaltyError("send_failed", "Kode belum bisa dikirim. Coba lagi sebentar lagi atau tanyakan poin ke kasir.");
      }
    } else {
      // A code nobody can receive is closed, so it can never be entered.
      await recordOtpSend(crm, merchantId, otp.id, { ok: false, error: `no sender: ${chosen.reason}` }, now);
    }
  }
  if (!sender || !emailTo) throw failure;
  // WhatsApp could not take it: a fresh code goes to the confirmed email. It closes the failed one, so only this one works.
  // One millisecond later, so the emailed code is the newest row (verifyOtp reads the latest by creation time).
  const emailNow = new Date(now.getTime() + 1);
  const otp = await createOtp(crm, { merchantId, phone, now: emailNow });
  try {
    const result = await sender.send({
      id: otp.id,
      channel: "email",
      to: emailTo,
      subject: `Kode verifikasi ${senderName || "nomor HP"}`,
      body: "Kode verifikasi nomor HP",
      purpose: "transactional",
      otp: { code: otp.code, senderName },
    });
    await recordOtpSend(crm, merchantId, otp.id, { ok: true, providerMessageId: result.providerMessageId, log: result.log }, emailNow);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "send failed";
    await recordOtpSend(crm, merchantId, otp.id, { ok: false, error: reason, log: error instanceof ProviderError ? error.log : undefined }, emailNow);
    console.error(`verification code by email for merchant ${merchantId} was not sent`, reason);
    throw new GuestLoyaltyError("send_failed", "Kode belum bisa dikirim. Coba lagi sebentar lagi atau tanyakan poin ke kasir.");
  }
  return { state: "code_sent", phone: maskPhone(phone), expiresAt: otp.expiresAt, via: "email", email: maskEmail(emailTo) };
}

/** Checks the code and signs the guest in with a verified number. */
export async function verifyGuest(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  input: { phone: unknown; code: unknown; ip: string; token?: string | null; rejoin?: unknown; promo?: unknown },
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const code = typeof input.code === "string" ? input.code.trim() : "";
  if (!/^\d{6}$/.test(code)) throw new GuestLoyaltyError("invalid_input", "Kode terdiri dari 6 angka.", { field: "code" });
  const { merchantId, storeId } = await place(db, merchantSlug, entryRequest);
  await limit(db, "otp_verify_ip", input.ip, now, "Terlalu banyak percobaan dari jaringan ini. Coba lagi sebentar lagi.");
  const crm = crmDb(db);
  // Without a number, the code is for the number this browser is signed in with ("verify to spend").
  const phone = input.phone === undefined || input.phone === null || input.phone === "" ? await sessionPhone(crm, merchantId, input.token, now) : phoneOf(input.phone);
  const check = await verifyOtp(crm, { merchantId, phone, code, now });
  if (!check.ok) {
    if (check.reason === "wrong") {
      throw new GuestLoyaltyError("code_wrong", "Kodenya belum cocok.", { attemptsLeft: check.attemptsLeft });
    }
    if (check.reason === "too_many") throw new GuestLoyaltyError("code_too_many", "Terlalu banyak kode salah. Minta kode baru.");
    throw new GuestLoyaltyError("code_expired", "Kodenya sudah tidak berlaku. Minta kode baru.");
  }
  // "Daftar lagi" (#748): a guest whose data was erased proves the number with a new code and agrees to a new profile.
  // That lifts the marker for this number only; points and vouchers of the old profile do not come back. WhatsApp
  // promos stay off unless the guest ticked the box.
  if (input.rejoin === true && (await isPhoneErased(crm, merchantId, phone))) {
    // One transaction: the marker is never lifted without the profile being made.
    await inTransaction(crm, async (trx) => {
      await revokePhoneErased(trx, merchantId, phone);
      const made = await identifyCustomer(trx, merchantId, { phone }, now);
      if (!made) throw new GuestLoyaltyError("not_found", ERASED_NUMBER_MESSAGE);
      if (input.promo === true) await recordConsent(trx, merchantId, made.customerId, "whatsapp", true, "poin_saya", null, now);
    });
  }
  return startGuestSession(crm, { merchantId, phone, verified: true, now, rewardOnSale: stampRewardOnSale(db, merchantId, storeId) });
}

/** Buys a reward with points for the signed-in member, at the store of the entry link. */
export async function redeemGuestReward(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  token: string | null | undefined,
  input: { programId: unknown; idempotencyKey: unknown; ip: string },
  now: Date = new Date(),
): Promise<{ code: string; pointsSpent: number; expiresAt: Date; duplicate: boolean }> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof input.programId !== "string" || !uuid.test(input.programId)) throw new GuestLoyaltyError("invalid_input", "Hadiah tidak ditemukan.", { field: "programId" });
  if (typeof input.idempotencyKey !== "string" || !uuid.test(input.idempotencyKey)) {
    throw new GuestLoyaltyError("invalid_input", "Permintaan tidak valid.", { field: "idempotencyKey" });
  }
  const { merchantId, storeId } = await place(db, merchantSlug, entryRequest);
  await limit(db, "loyalty_ip", input.ip, now, "Terlalu banyak permintaan dari jaringan ini. Coba lagi sebentar lagi.");
  const crm = crmDb(db);
  const session = await requireSession(crm, merchantId, token, now);
  const customerId = await memberIdForPhone(crm, merchantId, session.phone);
  if (!customerId) throw await noMemberError(crm, merchantId, session.phone);
  try {
    const reward = await redeemReward(crm, { merchantId, customerId, programId: input.programId, storeId, idempotencyKey: input.idempotencyKey, now });
    return { code: reward.code, pointsSpent: reward.pointsSpent, expiresAt: reward.expiresAt, duplicate: reward.duplicate };
  } catch (error) {
    if (error instanceof CrmError) throw new GuestLoyaltyError("reward_refused", error.message, { reason: error.code });
    throw error;
  }
}

/** How often "Poin saya" draws a new member QR, well inside the token's 90 seconds (#403). */
export const MEMBER_QR_REFRESH_SECONDS = 60;

/**
 * The member QR for "Poin saya" (#403, ADR-077): a one-time token the cashier scans to prove the guest
 * owns the number. Only a session verified by WhatsApp code gets one, as for spending points, so a
 * number typed without a code never shows a QR that opens its vouchers at the till.
 */
export async function issueGuestMemberQr(
  db: Kysely<DB>,
  merchantSlug: string,
  entryRequest: EntryRequest,
  token: string | null | undefined,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date; refreshInSeconds: number }> {
  const { merchantId } = await place(db, merchantSlug, entryRequest);
  const crm = crmDb(db);
  const session = await requireSession(crm, merchantId, token, now);
  // Per number, not per address: Poin saya asks every minute while the QR is open (#403).
  await limit(db, "member_qr_phone", `${merchantId}:${session.phone}`, now, "Terlalu banyak QR dibuat. Tutup lalu buka lagi sebentar lagi.");
  const customerId = await memberIdForPhone(crm, merchantId, session.phone);
  if (!customerId) throw await noMemberError(crm, merchantId, session.phone);
  const issued = await issueMemberToken(crm, merchantId, customerId, now);
  return { token: issued.token, expiresAt: issued.expiresAt, refreshInSeconds: MEMBER_QR_REFRESH_SECONDS };
}

/** The number of this browser's live session, for a code asked for without typing it again. */
async function sessionPhone(crm: ReturnType<typeof crmDb>, merchantId: string, token: string | null | undefined, now: Date): Promise<string> {
  const session = await readGuestSession(crm, merchantId, token, now);
  if (!session) throw new GuestLoyaltyError("not_signed_in", "Masuk dengan nomor HP dulu.");
  return session.phone;
}

/** What a guest reads when they try to spend from a number that was not verified by code (#145, ADR-064). */
const SPEND_NEEDS_CODE = "Verifikasi nomor HP dengan kode WhatsApp dulu untuk memakai poin.";

/**
 * The live session, verified by a WhatsApp code: spending points always needs one, whatever the
 * Studio switch says (#145 blocker 2, ADR-064). An unverified session is not enough even when the
 * number was verified before by someone else's browser.
 */
async function requireSession(crm: ReturnType<typeof crmDb>, merchantId: string, token: string | null | undefined, now: Date): Promise<GuestSession> {
  const session = await readGuestSession(crm, merchantId, token, now);
  if (!session) throw new GuestLoyaltyError("not_signed_in", "Masuk dengan nomor HP dulu.");
  const program = await readSavedProgram(crm, merchantId);
  if (!program?.isActive) throw new GuestLoyaltyError("program_inactive", "Program poin sedang tidak aktif.");
  if (!session.verified) throw new GuestLoyaltyError("verification_required", SPEND_NEEDS_CODE);
  return session;
}

/** Signs the browser out. */
export async function signOutGuest(db: Kysely<DB>, merchantSlug: string, token: string | null | undefined, now: Date = new Date()): Promise<void> {
  const merchant = await findMerchant(db, merchantSlug).catch((error: unknown) => {
    if (error instanceof GuestOrderError) return null;
    throw error;
  });
  if (merchant) await endGuestSession(crmDb(db), merchant.id, token, now);
}

/** A number with no member row: erased guests read why, everyone else reads how to earn points. */
async function noMemberError(crm: ReturnType<typeof crmDb>, merchantId: string, phone: string): Promise<GuestLoyaltyError> {
  const erased = await isPhoneErased(crm, merchantId, phone);
  return new GuestLoyaltyError("not_found", erased ? ERASED_NUMBER_MESSAGE : "Nomor ini belum punya poin. Poin masuk setelah pesanan pertama.");
}

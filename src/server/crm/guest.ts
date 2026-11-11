import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { sql } from "kysely";
import { resolveCustomerId, getCustomer, isVerified } from "./customers";
import { inTransaction, toInt, type CrmConn } from "./db";
import { emailSuppressions } from "./email-suppression";
import { DEFAULT_PROGRAM, readProgram, type LoyaltyMode } from "./program";
import type { ProviderLog } from "./sender";
import { fillStampCardsAfterVerification, nextStampExpiry, openStamps, stampRewardIsOnSale, type RewardOnSale } from "./stamps";
import type { DiscountType } from "./vouchers";

/*
 * What a guest sees of their membership in Servana Order (ADR-035): a phone code to prove the number,
 * a guest session in their browser, and a summary of points, tier, vouchers and rewards at the store
 * they are ordering from. Everything is scoped to one merchant; the store narrows what is shown.
 */

export const OTP_TTL_SECONDS = 300;
export const OTP_MAX_ATTEMPTS = 5;
const GUEST_SESSION_DAYS = 14;
/** A session's last_seen_at is refreshed at most this often, so reading it does not write on every request. */
const GUEST_SESSION_TOUCH_MS = 5 * 60_000;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** The stored form of a code: salted with the row id and the phone, so equal codes never share a hash. */
export function hashOtp(otpId: string, phone: string, code: string): string {
  return sha256(`${otpId}:${phone}:${code}`);
}

/** Six digits, leading zeros kept. */
function generateOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/**
 * Makes a new code for a number. Codes asked for earlier and still open stop working, so only the code
 * in the latest message is valid. Returns the plain code once, for sending; only its hash is stored.
 */
export async function createOtp(
  db: CrmConn,
  input: { merchantId: string; phone: string; now: Date; code?: string; ttlSeconds?: number },
): Promise<{ id: string; code: string; expiresAt: Date }> {
  const code = input.code ?? generateOtpCode();
  // The guest page's code lasts OTP_TTL_SECONDS; Counter's lasts as long as its message says (#607).
  const expiresAt = new Date(input.now.getTime() + (input.ttlSeconds ?? OTP_TTL_SECONDS) * 1000);
  return inTransaction(db, async (trx) => {
    await trx
      .updateTable("crm_phone_otps")
      .set({ consumed_at: input.now })
      .where("merchant_id", "=", input.merchantId)
      .where("phone", "=", input.phone)
      .where("consumed_at", "is", null)
      .execute();
    const id = randomUUID();
    await trx
      .insertInto("crm_phone_otps")
      .values({ id, merchant_id: input.merchantId, phone: input.phone, code_hash: hashOtp(id, input.phone, code), expires_at: expiresAt, created_at: input.now })
      .execute();
    return { id, code, expiresAt };
  });
}

/** Records how sending a code went. A code that could not be sent is closed, so it can never be entered. */
export async function recordOtpSend(
  db: CrmConn,
  merchantId: string,
  otpId: string,
  outcome: { ok: true; providerMessageId: string; log?: ProviderLog } | { ok: false; error: string; log?: ProviderLog },
  now: Date,
): Promise<void> {
  await db
    .updateTable("crm_phone_otps")
    .set(
      outcome.ok
        ? { sent_at: now, provider_message_id: outcome.providerMessageId, provider_log: outcome.log ? JSON.stringify(outcome.log) : null }
        : { consumed_at: now, error: outcome.error.slice(0, 500), provider_log: outcome.log ? JSON.stringify(outcome.log) : null },
    )
    .where("merchant_id", "=", merchantId)
    .where("id", "=", otpId)
    .execute();
}

export type OtpCheck =
  | { ok: true }
  | { ok: false; reason: "no_code" | "expired" | "too_many" }
  | { ok: false; reason: "wrong"; attemptsLeft: number };

/**
 * Checks a code against the latest one sent to the number. Each wrong code counts; after
 * OTP_MAX_ATTEMPTS the code stops working and the guest asks for a new one. The right code works once.
 */
export async function verifyOtp(db: CrmConn, input: { merchantId: string; phone: string; code: string; now: Date }): Promise<OtpCheck> {
  return inTransaction(db, async (trx) => {
    const row = await trx
      .selectFrom("crm_phone_otps")
      .select(["id", "code_hash", "attempts", "expires_at", "consumed_at", "sent_at"])
      .where("merchant_id", "=", input.merchantId)
      .where("phone", "=", input.phone)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(1)
      .forUpdate()
      .executeTakeFirst();
    if (!row || row.consumed_at || !row.sent_at) return { ok: false, reason: "no_code" };
    if (row.expires_at <= input.now) return { ok: false, reason: "expired" };
    if (row.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: "too_many" };
    const given = Buffer.from(hashOtp(row.id, input.phone, input.code.trim()), "hex");
    const stored = Buffer.from(row.code_hash, "hex");
    if (/^\d{6}$/.test(input.code.trim()) && given.length === stored.length && timingSafeEqual(given, stored)) {
      await trx.updateTable("crm_phone_otps").set({ consumed_at: input.now }).where("id", "=", row.id).execute();
      return { ok: true };
    }
    const attempts = row.attempts + 1;
    await trx.updateTable("crm_phone_otps").set({ attempts }).where("id", "=", row.id).execute();
    if (attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: "too_many" };
    return { ok: false, reason: "wrong", attemptsLeft: OTP_MAX_ATTEMPTS - attempts };
  });
}

/** Deletes codes a day after they expired; they are kept that long for support questions. */
export async function purgeOtps(db: CrmConn, now: Date): Promise<number> {
  const result = await db.deleteFrom("crm_phone_otps").where("expires_at", "<", new Date(now.getTime() - 86_400_000)).executeTakeFirst();
  return Number(result.numDeletedRows);
}

// ---------------------------------------------------------------- Guest sessions

export interface GuestSession {
  id: string;
  merchantId: string;
  phone: string;
  verified: boolean;
}

const SESSION_TOKEN = /^svg_[A-Za-z0-9_-]{43}$/;

/** Starts a guest session for a number. Returns the token for the cookie; only its hash is stored. */
export async function startGuestSession(
  db: CrmConn,
  /** `rewardOnSale` is required for a verified number, which can issue a waiting stamp card (T-31). */
  input: { merchantId: string; phone: string; now: Date } & ({ verified: true; rewardOnSale: RewardOnSale } | { verified: false; rewardOnSale: null }),
): Promise<{ token: string; expiresAt: Date }> {
  const token = `svg_${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date(input.now.getTime() + GUEST_SESSION_DAYS * 86_400_000);
  await db
    .insertInto("crm_guest_sessions")
    .values({
      merchant_id: input.merchantId,
      phone: input.phone,
      token_hash: sha256(token),
      verified_at: input.verified ? input.now : null,
      expires_at: expiresAt,
      created_at: input.now,
      last_seen_at: input.now,
    })
    .execute();
  if (input.verified) await markPhoneVerified(db, input.merchantId, input.phone, input.now, input.rewardOnSale);
  return { token, expiresAt };
}

/** The live session behind a cookie of this merchant, or null. Marks it seen, at most every few minutes. */
export async function readGuestSession(db: CrmConn, merchantId: string, token: string | null | undefined, now: Date): Promise<GuestSession | null> {
  if (!token || !SESSION_TOKEN.test(token)) return null;
  const row = await db
    .selectFrom("crm_guest_sessions")
    .select(["id", "merchant_id", "phone", "verified_at", "last_seen_at"])
    .where("merchant_id", "=", merchantId)
    .where("token_hash", "=", sha256(token))
    .where("revoked_at", "is", null)
    .where("expires_at", ">", now)
    .executeTakeFirst();
  if (!row) return null;
  if (now.getTime() - row.last_seen_at.getTime() > GUEST_SESSION_TOUCH_MS) {
    await db.updateTable("crm_guest_sessions").set({ last_seen_at: now }).where("merchant_id", "=", merchantId).where("id", "=", row.id).execute();
  }
  return { id: row.id, merchantId: row.merchant_id, phone: row.phone, verified: row.verified_at !== null };
}

export async function endGuestSession(db: CrmConn, merchantId: string, token: string | null | undefined, now: Date): Promise<void> {
  if (!token || !SESSION_TOKEN.test(token)) return;
  await db
    .updateTable("crm_guest_sessions")
    .set({ revoked_at: now })
    .where("merchant_id", "=", merchantId)
    .where("token_hash", "=", sha256(token))
    .where("revoked_at", "is", null)
    .execute();
}

/** Deletes sessions a day after they expired; signed-out sessions go at the same time. */
export async function purgeGuestSessions(db: CrmConn, now: Date): Promise<number> {
  const result = await db.deleteFrom("crm_guest_sessions").where("expires_at", "<", new Date(now.getTime() - 86_400_000)).executeTakeFirst();
  return Number(result.numDeletedRows);
}

/** Marks this one phone number of the merchant's member verified, when a member has it. */
export async function markPhoneVerified(db: CrmConn, merchantId: string, phone: string, now: Date, rewardOnSale: RewardOnSale): Promise<void> {
  await db
    .updateTable("crm_identities")
    .set({ verified_at: now })
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "phone")
    .where("value", "=", phone)
    .where("verified_at", "is", null)
    .execute();
  // A full stamp card that waited for this number is issued now (ADR-075).
  const customerId = await memberIdForPhone(db, merchantId, phone);
  if (customerId) await fillStampCardsAfterVerification(db, merchantId, customerId, now, rewardOnSale);
}

/** The active member of this merchant with the phone number, following merges; null when there is none. */
export async function memberIdForPhone(db: CrmConn, merchantId: string, phone: string): Promise<string | null> {
  const identity = await db
    .selectFrom("crm_identities")
    .select("customer_id")
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "phone")
    .where("value", "=", phone)
    .executeTakeFirst();
  return identity ? resolveCustomerId(db, merchantId, identity.customer_id) : null;
}

/**
 * The newest email the guest confirmed (double opt-in), for sending a code when WhatsApp cannot. An address
 * only typed on an order never counts, and one that hard-bounced is skipped.
 */
export async function verifiedEmailForPhone(db: CrmConn, merchantId: string, phone: string): Promise<string | null> {
  const customerId = await memberIdForPhone(db, merchantId, phone);
  if (!customerId) return null;
  const customer = await db.selectFrom("crm_customers").select("status").where("merchant_id", "=", merchantId).where("id", "=", customerId).executeTakeFirst();
  if (customer?.status !== "active") return null;
  const address = await db
    .selectFrom("crm_identities")
    .select("value")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("kind", "=", "email")
    .where("verified_at", "is not", null)
    .orderBy("verified_at", "desc")
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  if (!address || (await emailSuppressions(db, merchantId, address.value)).hardBounce) return null;
  return address.value;
}

// ---------------------------------------------------------------- Summary

interface GuestVoucher {
  code: string;
  name: string;
  discountType: DiscountType;
  value: number;
  maxDiscount: number | null;
  minSpend: number;
  expiresAt: Date;
  /** Null when it works for every channel. */
  channels: string[] | null;
}

export interface GuestReward {
  programId: string;
  name: string;
  pointsCost: number;
  discountType: DiscountType;
  value: number;
  maxDiscount: number | null;
  minSpend: number;
  /** Whether the balance covers it now. */
  affordable: boolean;
}

interface GuestMember {
  firstName: string | null;
  points: number;
  /** Rupiah the points are worth at the programme's point value. */
  pointsValue: number;
  tier: { name: string; color: string; rank: number } | null;
  /** The next tier and the spend still needed in the tier window. */
  nextTier: { name: string; remainingSpend: number } | null;
  nextExpiry: { points: number; expiresAt: Date } | null;
  vouchers: GuestVoucher[];
  rewards: GuestReward[];
  /**
   * Stamp mode (#405): the stamps on the current card. A full card turns into a voucher by itself;
   * `waitingVerification` is a full card held until the number is verified.
   */
  /** waitingReward: full, but the reward item is Habis or not sold at this branch, so the stamps wait (#573 U-A). */
  stampCard: { filled: number; perCard: number; waitingVerification: boolean; waitingReward: boolean } | null;
}

export interface GuestLoyalty {
  /** Whether points are being earned and used at all. */
  active: boolean;
  requiresVerification: boolean;
  mode: LoyaltyMode;
  stampsPerCard: number;
  /** Null when no member has this number yet: they become one with their first order. */
  member: GuestMember | null;
}

const programLive = (row: { is_active: boolean; starts_at: Date | null; ends_at: Date | null }, now: Date) =>
  row.is_active && (!row.starts_at || row.starts_at <= now) && (!row.ends_at || row.ends_at > now);

const atStore = (storeIds: string[] | null, storeId: string) => !storeIds || storeIds.includes(storeId);

/**
 * A member's loyalty as the guest sees it at one store: points and their worth, tier and the spend to
 * the next one, the points expiring first, their vouchers that work at this store and are not on
 * another open order, and the rewards their tier may buy here.
 */
export async function guestLoyalty(
  db: CrmConn,
  input: { merchantId: string; storeId: string; phone: string; now: Date; /** Whether the stamp reward is on sale at this branch (T-31). Required. */ rewardOnSale: RewardOnSale },
): Promise<GuestLoyalty> {
  const { merchantId, storeId, now } = input;
  const program = (await readProgram(db, merchantId)) ?? { merchantId, ...DEFAULT_PROGRAM };
  const base = { active: program.isActive, requiresVerification: program.redeemRequiresVerified, mode: program.mode, stampsPerCard: program.stampsPerCard };
  const stamps = program.mode === "stamps";
  const customerId = await memberIdForPhone(db, merchantId, input.phone);
  if (!customerId) return { ...base, member: null };
  const customer = await getCustomer(db, merchantId, customerId, now);
  if (!customer || customer.status !== "active") return { ...base, member: null };

  const [vouchers, rewards] = await Promise.all([
    db
      .selectFrom("crm_vouchers as v")
      .innerJoin("crm_voucher_programs as p", (join) => join.onRef("p.id", "=", "v.program_id").onRef("p.merchant_id", "=", "v.merchant_id"))
      .select(["v.code", "v.expires_at", "p.name", "p.discount_type", "p.value", "p.max_discount", "p.min_spend", "p.store_ids", "p.channels", "p.is_active", "p.starts_at", "p.ends_at"])
      .where("v.merchant_id", "=", merchantId)
      .where("v.customer_id", "=", customerId)
      .where("v.status", "=", "active")
      .where("v.expires_at", ">", now)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("crm_voucher_redemptions as r")
              .select(sql`1`.as("one"))
              .whereRef("r.voucher_id", "=", "v.id")
              .where("r.merchant_id", "=", merchantId)
              .where("r.status", "<>", "released"),
          ),
        ),
      )
      .orderBy("v.expires_at")
      .limit(20)
      .execute(),
    db
      .selectFrom("crm_voucher_programs")
      .select(["id", "name", "points_cost", "discount_type", "value", "max_discount", "min_spend", "store_ids", "is_active", "starts_at", "ends_at", "min_tier_rank"])
      .where("merchant_id", "=", merchantId)
      .where("points_cost", "is not", null)
      .where("min_tier_rank", "<=", customer.tier?.rank ?? 0)
      .orderBy("points_cost")
      .limit(20)
      .execute(),
  ]);

  const live = stamps ? await openStamps(db, merchantId, customerId, now) : 0;
  const nextExpiry = stamps ? await nextStampExpiry(db, merchantId, customerId, now) : customer.nextExpiry;
  const full = stamps && live >= program.stampsPerCard;
  const waitingVerification = full && program.redeemRequiresVerified && !(await isVerified(db, merchantId, customerId));
  // A full card that is not waiting for a number waits for the reward to be on sale here (#573 U-A).
  const waitingReward = full && !waitingVerification && !(await stampRewardIsOnSale(db, merchantId, program, input.rewardOnSale));
  const stampCard = stamps ? { filled: Math.min(live, program.stampsPerCard), perCard: program.stampsPerCard, waitingVerification, waitingReward } : null;
  // No levels in stamp mode (#557 QA S4): a stamp has no multiplier, so there is nothing to climb to.
  const nextTier = customer.nextTier && !stamps ? { name: customer.nextTier.name, remainingSpend: Math.max(0, customer.nextTier.minSpend - customer.windowSpend) } : null;
  return {
    ...base,
    member: {
      firstName: customer.name?.trim().split(/\s+/)[0] || null,
      // In stamp mode the live stamps, the number the card draws (review 5594572092, minor 2).
      points: stamps ? live : customer.pointsBalance,
      pointsValue: customer.pointsValue,
      tier: customer.tier && !stamps ? { name: customer.tier.name, color: customer.tier.color, rank: customer.tier.rank } : null,
      nextTier,
      nextExpiry,
      vouchers: vouchers
        .filter((row) => programLive(row, now) && atStore(row.store_ids, storeId))
        .map((row) => ({
          code: row.code,
          name: row.name,
          discountType: row.discount_type as DiscountType,
          value: toInt(row.value),
          maxDiscount: row.max_discount === null ? null : toInt(row.max_discount),
          minSpend: toInt(row.min_spend),
          expiresAt: row.expires_at,
          channels: row.channels,
        })),
      stampCard,
      // Stamps buy no catalogue reward; the full card issues its own voucher (ADR-075).
      rewards: program.isActive && !stamps
        ? rewards
            .filter((row) => programLive(row, now) && atStore(row.store_ids, storeId))
            .map((row) => ({
              programId: row.id,
              name: row.name,
              pointsCost: row.points_cost!,
              discountType: row.discount_type as DiscountType,
              value: toInt(row.value),
              maxDiscount: row.max_discount === null ? null : toInt(row.max_discount),
              minSpend: toInt(row.min_spend),
              affordable: customer.pointsBalance >= row.points_cost!,
            }))
        : [],
    },
  };
}

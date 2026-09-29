import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

export type RateKind =
  | "signup_ip"
  | "login_ip"
  | "pairing_ip"
  | "ai_merchant"
  | "guest_order_ip"
  | "guest_order_store"
  | "guest_quote_ip"
  | "loyalty_ip"
  | "otp_send_phone"
  | "otp_send_ip"
  | "otp_verify_ip";

export interface RateRule {
  limit: number;
  windowMs: number;
}

const HOUR = 60 * 60 * 1000;

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Limits by kind. AI calls per merchant can be raised with AI_DAILY_LIMIT_PER_MERCHANT. */
export function rateRule(kind: RateKind, env: Record<string, string | undefined> = process.env): RateRule {
  if (kind === "signup_ip") return { limit: 5, windowMs: HOUR };
  // Per-account lockout stops guessing one password; this stops one address trying many accounts.
  // Only failed sign-ins are counted (see login), so an office signing its staff in is never refused.
  if (kind === "login_ip") return { limit: 30, windowMs: 15 * 60 * 1000 };
  // A pairing code is 8 characters; this keeps one address from guessing through the code space.
  if (kind === "pairing_ip") return { limit: 10, windowMs: 15 * 60 * 1000 };
  // Checkout asks for a quote on every cart change, and a whole cafe can share one Wi-Fi address, so
  // this only stops a flood: a busy lunch of many guests editing their carts stays well under it.
  if (kind === "guest_quote_ip") return { limit: 3000, windowMs: 10 * 60 * 1000 };
  // Guests at one cafe often share its Wi-Fi address, so this only stops a flood, not a busy lunch.
  if (kind === "guest_order_ip") return { limit: 120, windowMs: 10 * 60 * 1000 };
  // Web orders one store takes in 10 minutes, whatever address they come from: a flood stop, far above
  // a busy lunch rush.
  if (kind === "guest_order_store") return { limit: 300, windowMs: 10 * 60 * 1000 };
  // Guest loyalty (ADR-035). Looking up a number or buying a reward: loose, since a cafe shares one address.
  if (kind === "loyalty_ip") return { limit: 60, windowMs: 15 * 60 * 1000 };
  // A WhatsApp code costs the merchant money and lands on someone's phone, so one number gets 3 in 15
  // minutes (subject: merchant and number) and one address 20.
  if (kind === "otp_send_phone") return { limit: 3, windowMs: 15 * 60 * 1000 };
  if (kind === "otp_send_ip") return { limit: 20, windowMs: 15 * 60 * 1000 };
  // Each code also stops after 5 wrong tries; this stops one address from trying many numbers' codes.
  if (kind === "otp_verify_ip") return { limit: 30, windowMs: 15 * 60 * 1000 };
  return { limit: positiveInt(env.AI_DAILY_LIMIT_PER_MERCHANT, 100), windowMs: 24 * HOUR };
}

/** Whether the subject is still under its limit, without recording anything. */
export async function rateAvailable(
  db: Kysely<DB>,
  kind: RateKind,
  subject: string,
  rule: RateRule = rateRule(kind),
  now: Date = new Date(),
): Promise<boolean> {
  const row = await db
    .selectFrom("rate_events")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("kind", "=", kind)
    .where("subject", "=", subject)
    .where("occurred_at", ">", new Date(now.getTime() - rule.windowMs))
    .executeTakeFirstOrThrow();
  return Number(row.count) < rule.limit;
}

/**
 * Records one action and says whether it is allowed. The count and the insert run under a lock on
 * the subject, so parallel requests cannot all slip past the limit. A refused action is not recorded.
 */
export async function consumeRate(
  db: Kysely<DB>,
  kind: RateKind,
  subject: string,
  rule: RateRule = rateRule(kind),
  now: Date = new Date(),
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${kind}:${subject}`}, 0))`.execute(trx);
    const since = new Date(now.getTime() - rule.windowMs);
    const row = await trx
      .selectFrom("rate_events")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("kind", "=", kind)
      .where("subject", "=", subject)
      .where("occurred_at", ">", since)
      .executeTakeFirstOrThrow();
    if (Number(row.count) >= rule.limit) return false;
    await trx.insertInto("rate_events").values({ kind, subject, occurred_at: now }).execute();
    // Old rows only slow the count down; keep the table small.
    await trx
      .deleteFrom("rate_events")
      .where("kind", "=", kind)
      .where("subject", "=", subject)
      .where("occurred_at", "<", new Date(now.getTime() - 24 * HOUR))
      .execute();
    return true;
  });
}

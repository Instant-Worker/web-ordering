import type { CrmConn } from "./db";

type Env = Record<string, string | undefined>;

/** Resend's free plan: 100 emails a day for the whole platform, not per merchant (PM CRM, 4 Nov). ASSUMPTION: the day resets at 00:00 UTC. */
export const DEFAULT_EMAIL_DAILY_LIMIT = 100;
/** Kept back for struks: a promo email may use only what is left after this many (PM CRM suggestion, 4 Nov). */
export const DEFAULT_EMAIL_RECEIPT_RESERVE = 30;

const positive = (value: string | undefined, fallback: number, min = 1) => {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isInteger(n) && n >= min ? n : fallback;
};

/** The platform's emails a day (EMAIL_DAILY_LIMIT) and the struks' reserve inside it (EMAIL_RECEIPT_RESERVE, 0 to limit). */
export function emailBudget(env: Env): { limit: number; reserve: number } {
  const limit = positive(env.EMAIL_DAILY_LIMIT, DEFAULT_EMAIL_DAILY_LIMIT);
  return { limit, reserve: Math.min(positive(env.EMAIL_RECEIPT_RESERVE, DEFAULT_EMAIL_RECEIPT_RESERVE, 0), limit) };
}

export const utcDayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
export const nextUtcDay = (now: Date) => new Date(utcDayStart(now).getTime() + 24 * 3600_000);

/** Emails the provider took since 00:00 UTC, every merchant together. */
export async function emailsSentToday(db: CrmConn, now: Date): Promise<number> {
  const row = await db
    .selectFrom("crm_messages")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("channel", "=", "email")
    .where("sent_at", ">=", utcDayStart(now))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/** A struk may use the whole day's budget; every other email only what is left after the reserve. */
export const emailAllowed = (kind: "receipt" | "other", sentToday: number, budget: { limit: number; reserve: number }) =>
  sentToday < (kind === "receipt" ? budget.limit : budget.limit - budget.reserve);

/** What the owner reads in the message history while the email waits for tomorrow. */
export const EMAIL_BUDGET_WAIT = "Ditunda: batas email harian platform sudah tercapai. Dikirim otomatis besok.";

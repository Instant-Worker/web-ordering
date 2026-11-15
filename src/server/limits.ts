import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { getEffectiveSetting } from "@/server/platform/settings";

export type RateKind =
  | "signup_ip"
  | "login_ip"
  | "pairing_ip"
  | "counter_enroll_ip"
  | "counter_enroll_account"
  | "password_reset_ip"
  | "staff_reset_link"
  | "forgot_password_ip"
  | "forgot_password_email"
  | "ai_merchant"
  | "agent_merchant"
  | "agent_export"
  | "guest_order_ip"
  | "payment_fraud_signal"
  | "guest_order_store"
  | "guest_quote_ip"
  | "guest_quote_phone"
  | "guest_offer_ip"
  | "loyalty_ip"
  | "otp_send_phone"
  | "otp_send_ip"
  | "otp_verify_ip"
  | "payment_check_ip"
  | "payment_manual_check_order"
  | "card_attempt_ip"
  | "card_attempt_order"
  | "guest_feedback_ip"
  | "guest_buzzer_ip"
  | "guest_buzzer_order"
  | "queue_display_ip"
  | "queue_display_bad_token"
  | "payment_notification_ip"
  | "payment_notification_order"
  | "whatsapp_inbound_ip"
  | "wa_inbound_minute"
  | "wa_inbound_hour"
  | "wa_reply_day"
  | "wa_unknown_word"
  | "wa_unknown_stop"
  | "email_webhook_ip"
  | "unsubscribe_token"
  | "unsubscribe_ip"
  | "reservation_ip"
  | "reservation_store"
  | "reservation_cancel_ip"
  | "win_campaign_ip"
  | "table_service_ip"
  | "table_service_table"
  | "table_service_read_ip"
  | "table_service_read_table"
  | "manager_pin_device"
  | "counter_lookup_device"
  | "counter_wa_code_device"
  | "counter_otp_device"
  | "counter_verify_device"
  | "member_qr_phone"
  | "email_optin_phone"
  | "style_test_user"
  | "short_link_miss_ip"
  | "kak_servi_session"
  | "kak_servi_ip"
  | "kak_servi_offer_session"
  | "kak_servi_offer_ip";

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
  // Pairing a Counter device inside the app (KSR-11). Failed sign-ins for pairing from one address: stricter
  // than the Studio sign-in because pairing is rare and a shop's till does it once. Only failures count.
  if (kind === "counter_enroll_ip") return { limit: 10, windowMs: 15 * 60 * 1000 };
  // Devices one account pairs (subject: user): a shop sets up a few tills in an afternoon, not a bulk tool.
  if (kind === "counter_enroll_account") return { limit: 10, windowMs: HOUR };
  // Failed reset-link tries from one address (KSR-12). A token has 256 random bits, so this only stops
  // an address that guesses; only refused tries count.
  if (kind === "password_reset_ip") return { limit: 10, windowMs: 15 * 60 * 1000 };
  // "Lupa password" asks (every ask counts, known address or not, so the count says nothing about accounts).
  // Per address: a person asks once or twice; more fills an inbox. Per network: an office can share one.
  if (kind === "forgot_password_ip") return { limit: 10, windowMs: HOUR };
  if (kind === "forgot_password_email") return { limit: 3, windowMs: HOUR };
  // Reset links a manager makes (subject: membership): a lockout or two in a shift, not a bulk tool.
  if (kind === "staff_reset_link") return { limit: 10, windowMs: HOUR };
  // Checkout asks for a quote on every cart change, and a whole cafe can share one Wi-Fi address, so
  // this only stops a flood: a busy lunch of many guests editing their carts stays well under it.
  if (kind === "guest_quote_ip") return { limit: 3000, windowMs: 10 * 60 * 1000 };
  // One offer is asked for when the cart opens or changes, plus one answer per offer.
  if (kind === "guest_offer_ip") return { limit: 1500, windowMs: 10 * 60 * 1000 };
  // Checkout prices again only when the guest leaves the phone field, so a real guest asks a few times;
  // this stops one phone being priced over and over to read its promo history (ADR-044).
  if (kind === "guest_quote_phone") return { limit: 20, windowMs: 10 * 60 * 1000 };
  // A card is tried a handful of times per order and per address; more is someone guessing card numbers (PAY-14).
  // One warning per signal and subject per hour (fraud-signals.ts): the count is the dedupe, not a limit on a guest.
  if (kind === "payment_fraud_signal") return { limit: 1, windowMs: HOUR };
  if (kind === "card_attempt_order") return { limit: 5, windowMs: 30 * 60 * 1000 };
  if (kind === "card_attempt_ip") return { limit: 15, windowMs: 30 * 60 * 1000 };
  // The status page asks every few seconds while a guest pays; a cafe of guests paying at once stays
  // well under this. The gateway itself is asked at most once per payment per few seconds.
  if (kind === "payment_check_ip") return { limit: 3000, windowMs: 10 * 60 * 1000 };
  // "Saya sudah bayar" asks the gateway on demand: a few presses per order are a worried guest, more is a loop on one order id.
  if (kind === "payment_manual_check_order") return { limit: 6, windowMs: 10 * 60 * 1000 };
  // A guest rates an order once, so this only stops one address flooding the form; a cafe whose
  // guests share its Wi-Fi still rates every order of a busy hour.
  if (kind === "guest_feedback_ip") return { limit: 120, windowMs: 10 * 60 * 1000 };
  // A guest changes a buzzer number at most 3 times per order (ADR-098); this only stops one address flooding the route.
  if (kind === "guest_buzzer_ip") return { limit: 120, windowMs: 10 * 60 * 1000 };
  // Whoever holds an order id can write to the order (ADR-041), so the route also counts attempts per order, refused ones too:
  // a guest changes a number 3 times (GUEST_BUZZER_CHANGES_MAX), the rest is a typo or two, and a loop on one id stops here.
  if (kind === "guest_buzzer_order") return { limit: 12, windowMs: 10 * 60 * 1000 };
  // The queue screen of a cafe polls every few seconds from one address (ORD2-13b); several screens and a shared Wi-Fi stay well under this.
  if (kind === "queue_display_ip") return { limit: 1500, windowMs: 10 * 60 * 1000 };
  // A screen with a wrong or revoked token (ADR-104) asks as often as a working one; this stops an address that guesses tokens, far below the polling above.
  if (kind === "queue_display_bad_token") return { limit: 60, windowMs: 10 * 60 * 1000 };
  // Midtrans notifications are limited per payment (the order_id in the body): a payment gets a few
  // status changes and resends, so one merchant's rush or one forged payment cannot delay another's.
  if (kind === "payment_notification_order") return { limit: 30, windowMs: 60 * 1000 };
  // Midtrans sends every merchant's notifications from its own few addresses, so the per-address limit
  // is only a backstop against a flood. Midtrans retries a notification that is refused.
  if (kind === "payment_notification_ip") return { limit: 6000, windowMs: 60 * 1000 };
  // A provider may send every inbound WhatsApp message from its own few addresses, so
  // this is only a backstop against a flood before the secret is checked (ADR-065).
  if (kind === "whatsapp_inbound_ip") return { limit: 6000, windowMs: 60 * 1000 };
  // One guest writing to one of our numbers (ADR-091): 6 a minute and 30 an hour per (channel, sender),
  // counted before a LID is resolved. Past it the message is dropped without a reply, because a "too
  // many" answer could itself bring a message back. BERHENTI and its family are never counted.
  if (kind === "wa_inbound_minute") return { limit: 6, windowMs: 60 * 1000 };
  if (kind === "wa_inbound_hour") return { limit: 30, windowMs: HOUR };
  // The answers a number sends to keywords: 300 a day per sending number, ASSUMPTION of the CRM spec, to be
  // reviewed after 30 days of data. BERHENTI's answer is not counted. The two notices go once a day to one
  // sender: the unknown-word notice, and "Kami belum bisa mengenali nomor ini" to a BERHENTI with nothing to stop.
  if (kind === "wa_reply_day") return { limit: 300, windowMs: 24 * HOUR };
  if (kind === "wa_unknown_word" || kind === "wa_unknown_stop") return { limit: 1, windowMs: 24 * HOUR };
  // Resend calls from its own few addresses for every merchant: a backstop before the signature (#535).
  if (kind === "email_webhook_ip") return { limit: 6000, windowMs: 60 * 1000 };
  // One-click unsubscribes, per verified token (a SHA-256 of it): Gmail and Yahoo post them from their own
  // shared addresses, so a tight limit per address would drop real unsubscribes once a campaign works
  // (#562). A repeat is idempotent; this only holds one link posted over and over. A forged token is
  // refused before either limit, so the subjects stay bounded to links we sent (review of #565).
  if (kind === "unsubscribe_token") return { limit: 30, windowMs: 10 * 60 * 1000 };
  // A coarse flood stop per address, far above one provider's share of a large campaign.
  if (kind === "unsubscribe_ip") return { limit: 3000, windowMs: 10 * 60 * 1000 };
  // Guests at one cafe often share its Wi-Fi address, so this only stops a flood, not a busy lunch.
  if (kind === "guest_order_ip") return { limit: 120, windowMs: 10 * 60 * 1000 };
  // Web orders one store takes in 10 minutes, whatever address they come from: a flood stop, far above
  // a busy lunch rush.
  if (kind === "guest_order_store") return { limit: 300, windowMs: 10 * 60 * 1000 };
  // A guest books once or twice; a cafe's shared Wi-Fi still has room for a table of friends each booking.
  if (kind === "reservation_ip") return { limit: 20, windowMs: 10 * 60 * 1000 };
  // Bookings one store takes in an hour from anywhere: a flood stop far above a busy evening.
  if (kind === "reservation_store") return { limit: 200, windowMs: HOUR };
  // Cancel links carry 256 random bits; this only stops one address hammering the endpoint.
  if (kind === "reservation_cancel_ip") return { limit: 30, windowMs: 10 * 60 * 1000 };
  // Draws and prize claims from status pages: each order plays once, so this only stops a flood from one address.
  if (kind === "win_campaign_ip") return { limit: 600, windowMs: 10 * 60 * 1000 };
  // A guest calling a waiter or asking for the bill: a table asks a few times a meal, and a repeat while
  // a request is still open only adds to it, so more than this in 10 minutes is someone pressing for fun.
  if (kind === "table_service_table") return { limit: 6, windowMs: 10 * 60 * 1000 };
  // The whole cafe shares one Wi-Fi address, so this only stops a flood across many tables.
  if (kind === "table_service_ip") return { limit: 300, windowMs: 10 * 60 * 1000 };
  // Reading the table's requests and bill: each phone at a table polls every 10 or 20 seconds while it
  // waits, so a table of eight on the bill page stays under this; a script hammering one QR does not.
  if (kind === "table_service_read_table") return { limit: 360, windowMs: 10 * 60 * 1000 };
  // Reads from one address across all its tables: a flood stop, sized for a full cafe on one Wi-Fi.
  if (kind === "table_service_read_ip") return { limit: 3000, windowMs: 10 * 60 * 1000 };
  // Failed manager PIN tries on one Counter device, across managers (#158). Each PIN also locks after
  // 5 wrong tries; this stops one device walking through every manager's PIN in turn. Only wrong and
  // locked tries count (approvals, no PIN set, not a manager do not), and the ceiling is soft
  // (src/server/counter/approvals.ts).
  if (kind === "manager_pin_device") return { limit: 20, windowMs: 15 * 60 * 1000 };
  // The guest at the till (#403). Looking up numbers on one Counter device: a busy till serves one guest
  // a minute at most, so this only stops a device walking through a list of numbers.
  if (kind === "counter_lookup_device") return { limit: 60, windowMs: 15 * 60 * 1000 };
  if (kind === "counter_wa_code_device") return { limit: 60, windowMs: 15 * 60 * 1000 };
  // WhatsApp codes sent from one device. Each number also keeps the guest's own limit (otp_send_phone).
  if (kind === "counter_otp_device") return { limit: 20, windowMs: 15 * 60 * 1000 };
  // Codes and member QRs tried on one device. Each code also stops after 5 wrong tries.
  if (kind === "counter_verify_device") return { limit: 30, windowMs: 15 * 60 * 1000 };
  // "QR untuk kasir" in Poin saya: a new token every 60 seconds while it is open, so 15 in 15 minutes
  // for a guest who keeps it open; per number, not per address, so a cafe's shared Wi-Fi is not used up.
  if (kind === "member_qr_phone") return { limit: 20, windowMs: 15 * 60 * 1000 };
  // Confirmation links asked for from one verified number in Poin saya (#630): a typo and a resend fit;
  // each address also gets at most 3 emails an hour whoever asks (EMAIL_OPTIN_ADDRESS_PER_HOUR).
  if (kind === "email_optin_phone") return { limit: 5, windowMs: HOUR };
  // "Kirim tes" in Isi pesan (#539) reaches the staff member's own inbox or phone and costs a send:
  // enough to try every style, not a way to send in bulk (subject: merchant and user).
  if (kind === "style_test_user") return { limit: 10, windowMs: HOUR };
  // Unknown short codes from one address (#690). A guest opens a code from their own message, so a
  // miss is a typo at most; only misses count, and past the limit every code answers as unknown.
  if (kind === "short_link_miss_ip") return { limit: 30, windowMs: 15 * 60 * 1000 };
  // Kak Servi on the web (ROB-02b, ADR-107): model messages, both ASSUMPTIONS. 30 per anonymous session (cookie) per
  // day, and 120 per address per hour (a cafe shares one Wi-Fi address). A tap on a button or a cart control is no
  // model message and is never counted. Past either, the chat goes on without the model.
  if (kind === "kak_servi_session") return { limit: 30, windowMs: 24 * HOUR };
  if (kind === "kak_servi_ip") return { limit: 120, windowMs: HOUR };
  // Asking for an offer and logging its answer make no model call but write the offer log: one session or address cannot flood it (ROB-05a).
  if (kind === "kak_servi_offer_session") return { limit: 60, windowMs: 24 * HOUR };
  if (kind === "kak_servi_offer_ip") return { limit: 300, windowMs: HOUR };
  // Guest loyalty (ADR-035). Looking up a number or buying a reward: loose, since a cafe shares one address.
  if (kind === "loyalty_ip") return { limit: 60, windowMs: 15 * 60 * 1000 };
  // A WhatsApp code costs the merchant money and lands on someone's phone, so one number gets 3 in 15
  // minutes (subject: merchant and number) and one address 20.
  if (kind === "otp_send_phone") return { limit: 3, windowMs: 15 * 60 * 1000 };
  if (kind === "otp_send_ip") return { limit: 20, windowMs: 15 * 60 * 1000 };
  // Each code also stops after 5 wrong tries; this stops one address from trying many numbers' codes.
  if (kind === "otp_verify_ip") return { limit: 30, windowMs: 15 * 60 * 1000 };
  // Questions to the Studio agent per merchant (subject: merchant id). The per-persona monthly pool (agent_quota) is the
  // budget; this daily cap stops a burst. Raise it with AGENT_DAILY_LIMIT_PER_MERCHANT.
  if (kind === "agent_merchant") return { limit: positiveInt(env.AGENT_DAILY_LIMIT_PER_MERCHANT, 200), windowMs: 24 * HOUR };
  // CSV downloads of agent tables per merchant (subject: merchant id): a file is cheap but a loop on it reads the report tables each time.
  if (kind === "agent_export") return { limit: 60, windowMs: HOUR };
  return { limit: positiveInt(env.AI_DAILY_LIMIT_PER_MERCHANT, 100), windowMs: 24 * HOUR };
}

/**
 * `rateRule` with the two per-merchant daily AI limits read from Servana Admin (#1541): a row an admin set wins, else the old
 * environment variable, else the default, so nothing changes until a row is set.
 */
export async function effectiveRateRule(db: Kysely<DB>, kind: RateKind): Promise<RateRule> {
  const rule = rateRule(kind);
  if (kind === "agent_merchant") return { ...rule, limit: await getEffectiveSetting(db, "agent_daily_limit_per_merchant") };
  if (kind === "ai_merchant") return { ...rule, limit: await getEffectiveSetting(db, "ai_daily_limit_per_merchant") };
  return rule;
}

/** Whether the subject is still under its limit, without recording anything. */
export async function rateAvailable(
  db: Kysely<DB>,
  kind: RateKind,
  subject: string,
  rule?: RateRule,
  now: Date = new Date(),
): Promise<boolean> {
  const { limit, windowMs } = rule ?? (await effectiveRateRule(db, kind));
  const row = await db
    .selectFrom("rate_events")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("kind", "=", kind)
    .where("subject", "=", subject)
    .where("occurred_at", ">", new Date(now.getTime() - windowMs))
    .executeTakeFirstOrThrow();
  return Number(row.count) < limit;
}

/**
 * Records one action and says whether it is allowed. The count and the insert run under a lock on
 * the subject, so parallel requests cannot all slip past the limit. A refused action is not recorded.
 */
export async function consumeRate(
  db: Kysely<DB>,
  kind: RateKind,
  subject: string,
  rule?: RateRule,
  now: Date = new Date(),
): Promise<boolean> {
  const { limit, windowMs } = rule ?? (await effectiveRateRule(db, kind));
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${kind}:${subject}`}, 0))`.execute(trx);
    const since = new Date(now.getTime() - windowMs);
    const row = await trx
      .selectFrom("rate_events")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("kind", "=", kind)
      .where("subject", "=", subject)
      .where("occurred_at", ">", since)
      .executeTakeFirstOrThrow();
    if (Number(row.count) >= limit) return false;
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

/** What `consumeRateOnce` answers: allowed or not, and a way to give the action back. */
export interface RateSpend {
  allowed: boolean;
  /** Gives the action back, as if it never ran: the provider refused it, so nothing was sent. */
  release: () => Promise<void>;
}

/**
 * `consumeRate` for an action the client may repeat under one key (a retry after a lost answer):
 * the first call with `once` counts, a repeat in the same window is allowed without counting again
 * (QA on #600: the same nonce counted twice). The key is kept beside the count, under the same lock.
 * `release` gives the action and its key back, so a send the provider refused costs nothing (Hermes
 * on #600). A repeat under the same key is not counted, so what stops it going out twice is the
 * provider's idempotency key made from the same nonce (`styleTestId`, sent to OpenWA and Resend): a
 * change to how either key is made changes what the hourly cap promises (Hermes on #609).
 */
export async function consumeRateOnce(
  db: Kysely<DB>,
  kind: RateKind,
  subject: string,
  once: string,
  rule?: RateRule,
  now: Date = new Date(),
): Promise<RateSpend> {
  const { limit, windowMs } = rule ?? (await effectiveRateRule(db, kind));
  const keyKind = `${kind}#once`;
  const keySubject = `${subject}#${once}`;
  const nothing = async () => undefined;
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${kind}:${subject}`}, 0))`.execute(trx);
    const since = new Date(now.getTime() - windowMs);
    const seen = await trx
      .selectFrom("rate_events")
      .select("id")
      .where("kind", "=", keyKind)
      .where("subject", "=", keySubject)
      .where("occurred_at", ">", since)
      .executeTakeFirst();
    if (seen) return { allowed: true, release: nothing };
    const row = await trx
      .selectFrom("rate_events")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("kind", "=", kind)
      .where("subject", "=", subject)
      .where("occurred_at", ">", since)
      .executeTakeFirstOrThrow();
    if (Number(row.count) >= limit) return { allowed: false, release: nothing };
    const written = await trx
      .insertInto("rate_events")
      .values([
        { kind, subject, occurred_at: now },
        { kind: keyKind, subject: keySubject, occurred_at: now },
      ])
      .returning("id")
      .execute();
    // Old rows only slow the count down; keep the table small.
    const old = new Date(now.getTime() - 24 * HOUR);
    await trx.deleteFrom("rate_events").where("kind", "=", kind).where("subject", "=", subject).where("occurred_at", "<", old).execute();
    await trx.deleteFrom("rate_events").where("kind", "=", keyKind).where("occurred_at", "<", old).execute();
    const ids = written.map((w) => w.id);
    return { allowed: true, release: async () => void (await db.deleteFrom("rate_events").where("id", "in", ids).execute()) };
  });
}

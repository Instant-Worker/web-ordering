import { sql } from "kysely";
import { senderModes } from "./providers";
import { openWaConfig, openWaSessionReady } from "./providers/openwa";
import { officialWhatsApp } from "./providers/waba";
import { ownNumberUp } from "@/server/whatsapp/channels";
import { inTransaction, type CrmConn, type CrmTx } from "./db";
import { CRM_TIME_ZONE } from "./time";
import { inSendHours, localDay, nextSendStart, promoDailyLimit, promoGapMs, shouldPausePromos, waGuardConfig, type WaGuardConfig } from "./wa-guard";

/*
 * The per-number state behind the OpenWA guards (ADR-071, migration 0083). One row per sending
 * number (the OpenWA session), shared by every merchant on the deployment: the pause and the daily
 * limit protect the number, so they hold for all merchants at once. The row has no merchant data.
 */

/** The branch time zones of one merchant, for promo send hours. */
export interface StoreTimeZones {
  byStore: Record<string, string>;
  /** The merchant's first store, for a customer with no order at a known store. */
  firstStoreId: string | null;
}

export type StoreTimeZonesLookup = (merchantId: string) => Promise<StoreTimeZones>;

/** What the dispatcher needs to guard WhatsApp promos. Absent, promos are not guarded (the development fake). */
/** A promo goes only to a number that wrote to us within this many days (ADR-071). */
export const PROMO_REPLY_WINDOW_DAYS = 90;

/** Records that a guest's number wrote to ours. Per phone: the sender is one number, so no merchant is stored. */
export async function touchWhatsAppContact(db: CrmConn, phone: string, now: Date): Promise<void> {
  await db
    .insertInto("crm_whatsapp_contacts")
    .values({ phone, last_inbound_at: now })
    .onConflict((oc) => oc.column("phone").doUpdateSet({ last_inbound_at: now }).where("crm_whatsapp_contacts.last_inbound_at", "<", now))
    .execute();
}

/** Whether the number wrote to ours within the window: the only numbers a WhatsApp promo may reach. */
export async function wroteFirst(db: CrmConn, phone: string | null, now: Date): Promise<boolean> {
  if (!phone) return false;
  const since = new Date(now.getTime() - PROMO_REPLY_WINDOW_DAYS * 86_400_000);
  const row = await db.selectFrom("crm_whatsapp_contacts").select("phone").where("phone", "=", phone).where("last_inbound_at", ">", since).executeTakeFirst();
  return row !== undefined;
}

export interface WhatsAppGuard {
  config: WaGuardConfig;
  /** The sending number's key: the OpenWA session id. */
  senderKey: string;
  /** The `whatsapp_channels` row of this number, when it has one (ADR-091). */
  channelId?: string | null;
  timeZones?: StoreTimeZonesLookup;
  random?: () => number;
  /** Whether the number's session is connected; asked when a pause runs out. Absent, it is assumed connected. */
  sessionReady?: () => Promise<boolean>;
}

/**
 * Where the WhatsApp number stands for promos right now, as Studio says it (ADR-071, guard 10). Null
 * from `promoGate` when WhatsApp promos are not paced (the development fake, or WhatsApp off).
 */
export interface PromoGate {
  paused: boolean;
  /** Paused twice today: promos wait until tomorrow. */
  stoppedForDay: boolean;
  /** Today's limit is used up. */
  capped: boolean;
  /** Inside the send hours (09.00–20.00). */
  inHours: boolean;
  /** Sending starts again tomorrow, not later today. */
  resumeTomorrow: boolean;
  /** The opening hour, as Studio writes it: "09.00". */
  resumeAt: string;
}

export interface PromoGateView {
  paused: boolean;
  stoppedForDay: boolean;
  /** The day's limit is used up. */
  capped: boolean;
  sentToday: number;
  limitToday: number;
}

const HOUR_MS = 3_600_000;

async function lockSender(trx: CrmTx, senderKey: string, now: Date) {
  await trx.insertInto("crm_whatsapp_senders").values({ sender_key: senderKey, updated_at: now }).onConflict((oc) => oc.column("sender_key").doNothing()).execute();
  return trx.selectFrom("crm_whatsapp_senders").selectAll().where("sender_key", "=", senderKey).forUpdate().executeTakeFirstOrThrow();
}

const dayText = (value: Date | string | null): string | null => {
  if (value === null) return null;
  if (typeof value === "string") return value.slice(0, 10);
  // A DATE column comes back as local midnight of the database client; read its calendar day.
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
};

/** At most this many queued promos are read for one turn (in pages of `scan`). */
const MAX_PROMO_SCAN = 2_000;

/** The branch time zone of the customer's latest order, else the merchant's first store, else Jakarta. */
function branchTimeZone(lastStoreId: string | null, zones: StoreTimeZones | null): string {
  if (!zones) return CRM_TIME_ZONE;
  const storeId = lastStoreId && zones.byStore[lastStoreId] ? lastStoreId : zones.firstStoreId;
  return (storeId && zones.byStore[storeId]) || CRM_TIME_ZONE;
}

/**
 * The time zone of a customer's branch, for promo send hours, from their latest order's store
 * (`lastStoreId`, read in the caller's own query), else the merchant's first; Jakarta without the
 * guard's zones (the development fake, or WhatsApp off). Each merchant's zones are read once per
 * lookup made, so one dispatch tick asks once per merchant, never once per message (Hermes on #673).
 */
export function branchZones(guard: WhatsAppGuard | null): (merchantId: string, lastStoreId: string | null) => Promise<string> {
  const zones = new Map<string, Promise<StoreTimeZones | null>>();
  return async (merchantId, lastStoreId) => {
    if (!guard?.timeZones) return CRM_TIME_ZONE;
    if (!zones.has(merchantId)) zones.set(merchantId, guard.timeZones(merchantId));
    return branchTimeZone(lastStoreId, await zones.get(merchantId)!);
  };
}

/**
 * Takes the number's next promo turn, inside the caller's claim transaction: returns the id of one
 * due WhatsApp promo to send now, or null. Nothing is taken while the number is paused, has used up
 * today's limit (warm-up included), or is still inside the random gap after the last promo; a promo
 * whose branch is outside send hours waits where it is. A promo taken counts toward today's limit
 * whether or not the send then succeeds, since a failed send may still have reached WhatsApp.
 */
export type PromoScope = { kind: "all" } | { kind: "merchant"; merchantId: string } | { kind: "shared" };

/**
 * The merchants with a due WhatsApp promo that the shared number carries (those whose own number is
 * not up), the one that sent least recently on it first (ADR-091, owner 3 Nov): one merchant with 500
 * queued does not use the day's 200 before the others get a turn.
 */
async function sharedTurnOrder(trx: CrmTx, guard: WhatsAppGuard, now: Date): Promise<string[]> {
  const rows = await sql<{ merchant_id: string }>`
    SELECT q.merchant_id FROM (SELECT DISTINCT m.merchant_id FROM crm_messages m
      WHERE m.status = 'queued' AND m.channel = 'whatsapp' AND m.purpose = 'marketing' AND m.send_after <= ${now} AND NOT ${ownNumberUp("m.merchant_id", now)}) q
    ORDER BY (SELECT max(p.sent_at) FROM crm_messages p WHERE p.merchant_id = q.merchant_id AND p.channel = 'whatsapp' AND p.purpose = 'marketing'
        AND p.sent_at >= ${new Date(now.getTime() - 2 * 86_400_000)} AND (p.channel_id IS NULL OR p.channel_id = ${guard.channelId ?? null})) NULLS FIRST, q.merchant_id`.execute(trx);
  return rows.rows.map((r) => r.merchant_id);
}

export async function takePromoTurn(trx: CrmTx, guard: WhatsAppGuard, now: Date, scan = 100, scope: PromoScope = { kind: "all" }): Promise<string | null> {
  const { config } = guard;
  const state = await lockSender(trx, guard.senderKey, now);
  if (state.paused_until && state.paused_until > now) return null;
  const today = localDay(now, CRM_TIME_ZONE);
  const firstPromoOn = dayText(state.first_promo_on);
  const count = dayText(state.promo_day) === today ? state.promo_count : 0;
  if (count >= promoDailyLimit(config, firstPromoOn, today)) return null;
  if (state.next_promo_at && state.next_promo_at > now) return null;

  // The queue is read in pages, oldest first, until a promo whose branch is inside its hours turns
  // up: promos waiting for their branch's hours must not hide one that may go now (Hermes on #576).
  // Pages are read without locks; only the promo picked is locked, and a row another worker holds is
  // passed over. MAX_PROMO_SCAN bounds one turn's work.
  const zones = new Map<string, Promise<StoreTimeZones | null>>();
  let picked: string | null = null;
  // The last row read; compared in SQL, since a JavaScript Date drops the column's microseconds.
  let after: string | null = null;
  // One pass over the queue, or one per merchant in the shared number's turn order; the scan budget is shared.
  const merchants: (string | null)[] = scope.kind === "all" ? [null] : scope.kind === "merchant" ? [scope.merchantId] : await sharedTurnOrder(trx, guard, now);
  let at = 0;
  // `scanned` counts rows read, not pages, so a merchant whose page is empty or all outside its hours does not eat the budget of the others.
  for (let scanned = 0; !picked && at < merchants.length && scanned < MAX_PROMO_SCAN; ) {
    const only = merchants[at];
    const page: { id: string; merchant_id: string; customer_id: string; last_store_id: string | null }[] = await trx
      .selectFrom("crm_messages as m")
      .select(["m.id", "m.merchant_id", "m.customer_id"])
      .select((eb) =>
        eb
          .selectFrom("crm_orders as o")
          .select("o.store_id")
          .whereRef("o.merchant_id", "=", "m.merchant_id")
          .whereRef("o.customer_id", "=", "m.customer_id")
          .orderBy("o.ordered_at", "desc")
          .limit(1)
          .as("last_store_id"),
      )
      .where("m.status", "=", "queued")
      .where("m.channel", "=", "whatsapp")
      .where("m.purpose", "=", "marketing")
      .where("m.send_after", "<=", now)
      .$if(only !== null, (q) => q.where("m.merchant_id", "=", only!))
      .$if(after !== null, (q) =>
        q.where(sql<boolean>`(m.send_after, m.created_at, m.id) > (SELECT p.send_after, p.created_at, p.id FROM crm_messages p WHERE p.id = ${after}::uuid)`),
      )
      // A row whose consent was withdrawn must not take a turn: taking one spends a slot of the day and
      // pushes the gap out, and the row is then suppressed at dispatch without ever reaching WhatsApp.
      // BERHENTI (this PR) withdraws consent while a campaign is still queued, so those rows are common.
      // Dispatch still re-checks consent as the second line of defence.
      // Likewise a number that never wrote to us takes no turn (ADR-071): it is never sent a promo.
      .where((eb) =>
        eb.or([
          eb.exists(
            eb
              .selectFrom("crm_whatsapp_contacts as w")
              .select("w.phone")
              .whereRef("w.phone", "=", "m.to_address")
              .where("w.last_inbound_at", ">", new Date(now.getTime() - PROMO_REPLY_WINDOW_DAYS * 86_400_000)),
          ),
          // The owner's test copies (ADR-079) need no message first.
          eb.exists(eb.selectFrom("crm_customers as tc").select("tc.id").whereRef("tc.merchant_id", "=", "m.merchant_id").whereRef("tc.id", "=", "m.customer_id").where("tc.is_test", "=", true)),
        ]),
      )
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("crm_current_consents as c")
            .select("c.customer_id")
            .whereRef("c.merchant_id", "=", "m.merchant_id")
            .whereRef("c.customer_id", "=", "m.customer_id")
            .where("c.channel", "=", "whatsapp")
            .where("c.purpose", "=", "marketing")
            .where("c.granted", "=", true),
        ),
      )
      .orderBy("m.send_after")
      .orderBy("m.created_at")
      .orderBy("m.id")
      .limit(scan)
      .execute();
    scanned += page.length;
    for (const message of page) {
      if (!zones.has(message.merchant_id)) zones.set(message.merchant_id, guard.timeZones ? guard.timeZones(message.merchant_id) : Promise.resolve(null));
      if (!inSendHours(config, now, branchTimeZone(message.last_store_id, await zones.get(message.merchant_id)!))) continue;
      const locked = await trx
        .selectFrom("crm_messages")
        .select("id")
        .where("id", "=", message.id)
        .where("status", "=", "queued")
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();
      if (locked) {
        picked = locked.id;
        break;
      }
    }
    if (page.length < scan) {
      at++;
      after = null;
      continue;
    }
    after = page[page.length - 1].id;
  }
  if (!picked) return null;
  await trx
    .updateTable("crm_whatsapp_senders")
    .set({
      first_promo_on: firstPromoOn ?? today,
      promo_day: today,
      promo_count: count + 1,
      next_promo_at: new Date(now.getTime() + promoGapMs(config, guard.random)),
      // A pause that has run out is cleared with a fresh window, so old failures do not pause it again.
      ...(state.paused_until ? { paused_at: null, paused_until: null, paused_reason: null, window_started_at: now, window_attempts: 0, window_failures: 0 } : {}),
      updated_at: now,
    })
    .where("sender_key", "=", guard.senderKey)
    .execute();
  return picked;
}

/**
 * Gives back a promo turn whose message was held without reaching WhatsApp: a test copy to an address
 * off the owner's test list (ADR-079). The day's count goes down by one and the next promo may go now;
 * nothing was sent, so no gap is owed. Only today's count, never below zero.
 */
export async function returnPromoTurn(db: CrmConn, guard: WhatsAppGuard, now: Date): Promise<void> {
  await db
    .updateTable("crm_whatsapp_senders")
    .set((eb) => ({ promo_count: eb("promo_count", "-", 1), next_promo_at: now, updated_at: now }))
    .where("sender_key", "=", guard.senderKey)
    .where(sql<boolean>`promo_day = ${localDay(now, CRM_TIME_ZONE)}::date`)
    .where("promo_count", ">", 0)
    .execute();
}

export type WhatsAppOutcome = "sent" | "failed" | "session_down";

/**
 * Counts one WhatsApp send of any kind in the number's hour, and pauses promos when a failure takes
 * the hour past the limit or the session dropped. A pause already running is extended, never shortened.
 */
export async function recordWhatsAppOutcome(db: CrmConn, guard: WhatsAppGuard, outcome: WhatsAppOutcome, now: Date): Promise<void> {
  await inTransaction(db, async (trx) => {
    const state = await lockSender(trx, guard.senderKey, now);
    const fresh = !state.window_started_at || state.window_started_at.getTime() <= now.getTime() - HOUR_MS;
    const attempts = (fresh ? 0 : state.window_attempts) + 1;
    const failures = (fresh ? 0 : state.window_failures) + (outcome === "sent" ? 0 : 1);
    // Only a failure starts or extends a pause: a send that worked never keeps promos waiting longer.
    const reason = outcome === "session_down" ? "session_down" : outcome === "failed" && shouldPausePromos(guard.config, attempts, failures) ? "failure_rate" : null;
    const running = Boolean(state.paused_until && state.paused_until > now);
    const today = localDay(now, CRM_TIME_ZONE);
    // A new pause counts toward the day's two; extending one that runs does not (PM CRM, 21 Oct).
    const pausesToday = (dayText(state.pause_day) === today ? state.pauses_today : 0) + (reason && !running ? 1 : 0);
    const repeated = (running && state.paused_reason === "repeated") || (reason !== null && pausesToday >= 2);
    const until = repeated ? nextLocalMidnight(now) : new Date(now.getTime() + guard.config.pauseMinutes * 60_000);
    await trx
      .updateTable("crm_whatsapp_senders")
      .set({
        window_started_at: fresh ? now : state.window_started_at,
        window_attempts: attempts,
        window_failures: failures,
        ...(reason
          ? {
              paused_at: running ? state.paused_at : now,
              paused_until: running && state.paused_until! > until ? state.paused_until : until,
              paused_reason: repeated ? "repeated" : reason,
              pause_day: today,
              pauses_today: pausesToday,
            }
          : {}),
        updated_at: now,
      })
      .where("sender_key", "=", guard.senderKey)
      .execute();
  });
}

/** The next midnight on Jakarta's calendar, when a day's stop ends. */
function nextLocalMidnight(now: Date): Date {
  const [year, month, day] = localDay(now, CRM_TIME_ZONE).split("-").map(Number);
  // Jakarta is UTC+7 all year.
  return new Date(Date.UTC(year, month - 1, day + 1) - 7 * HOUR_MS);
}

/**
 * Whether promos may be taken this turn, asked before the claim. A pause that has run out ends only
 * when the session is connected (PM CRM, 21 Oct); otherwise it runs another pause length, and OpenWA
 * is asked again then. A pause that has not run out is left to `takePromoTurn`, without asking OpenWA.
 */
export async function promoTurnAllowed(db: CrmConn, guard: WhatsAppGuard, now: Date): Promise<boolean> {
  const state = await db.selectFrom("crm_whatsapp_senders").select(["paused_until"]).where("sender_key", "=", guard.senderKey).executeTakeFirst();
  if (!state?.paused_until || state.paused_until > now) return true;
  if (!guard.sessionReady || (await guard.sessionReady())) return true;
  await db
    .updateTable("crm_whatsapp_senders")
    .set({ paused_until: new Date(now.getTime() + guard.config.pauseMinutes * 60_000), updated_at: now })
    .where("sender_key", "=", guard.senderKey)
    // Only the pause that was read: a worker that already extended it is not extended again.
    .where("paused_until", "=", state.paused_until)
    .execute();
  return false;
}

/** Where the number stands today, for Studio's honest status. */
export async function promoGateView(db: CrmConn, config: WaGuardConfig, senderKey: string, now: Date): Promise<PromoGateView> {
  const state = await db.selectFrom("crm_whatsapp_senders").selectAll().where("sender_key", "=", senderKey).executeTakeFirst();
  const today = localDay(now, CRM_TIME_ZONE);
  const limitToday = promoDailyLimit(config, dayText(state?.first_promo_on ?? null), today);
  const sentToday = state && dayText(state.promo_day) === today ? state.promo_count : 0;
  const paused = Boolean(state?.paused_until && state.paused_until > now);
  return { paused, stoppedForDay: paused && state?.paused_reason === "repeated", capped: sentToday >= limitToday, sentToday, limitToday };
}

/** One day of the number's promo capacity, in Jakarta time (where the daily limit is counted). */
export interface PromoCapacityDay {
  /** Promos the number can still send that day. */
  slots: number;
  /** When that day's send hours end, as an ISO time. */
  endsAt: string;
}

/**
 * The number's promo capacity for the coming `days` days, today first (#593, PM CRM): today's
 * remaining slots (none once today's send hours are over), then each day's warm-up limit
 * (30/100/200 by default). Used to say "Dikirim bertahap selama N hari" before a promo is sent.
 */
export async function promoCapacity(db: CrmConn, config: WaGuardConfig, senderKey: string, now: Date, days = 60): Promise<PromoCapacityDay[]> {
  const state = await db.selectFrom("crm_whatsapp_senders").selectAll().where("sender_key", "=", senderKey).executeTakeFirst();
  const today = localDay(now, CRM_TIME_ZONE);
  const firstPromoOn = dayText(state?.first_promo_on ?? null) ?? today;
  const sentToday = state && dayText(state.promo_day) === today ? state.promo_count : 0;
  const [year, month, day] = today.split("-").map(Number);
  const out: PromoCapacityDay[] = [];
  for (let k = 0; k < days; k++) {
    // Jakarta is UTC+7 all year.
    const endsAt = new Date(Date.UTC(year, month - 1, day + k, config.hours[1]) - 7 * HOUR_MS);
    const date = localDay(new Date(Date.UTC(year, month - 1, day + k, 12) - 7 * HOUR_MS), CRM_TIME_ZONE);
    const limit = promoDailyLimit(config, firstPromoOn, date);
    const slots = k === 0 ? (now >= endsAt ? 0 : Math.max(0, limit - sentToday)) : limit;
    out.push({ slots, endsAt: endsAt.toISOString() });
  }
  return out;
}

/** WhatsApp promos already waiting for the number, from every merchant on it: they go first. */
export async function promoBacklog(db: CrmConn): Promise<number> {
  const row = await db
    .selectFrom("crm_messages")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("status", "=", "queued")
    .where("channel", "=", "whatsapp")
    .where("purpose", "=", "marketing")
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

/**
 * The guards whenever WhatsApp is live, keyed by the OpenWA session (ADR-071). Null for the
 * development fake and while WhatsApp is off: nothing then reaches a real number.
 */
export function liveWhatsAppGuard(env: Record<string, string | undefined> = process.env, timeZones?: StoreTimeZonesLookup): WhatsAppGuard | null {
  if (senderModes(env).whatsapp !== "live") return null;
  // The official API has no session to poll; the same limits apply, kept under one key for the Servana number (ADR-116).
  if (officialWhatsApp(env)) return { config: waGuardConfig(env), senderKey: "waba", timeZones, sessionReady: async () => true };
  const openWa = openWaConfig(env);
  // Live without a valid OpenWA config sends nothing, so there is no number to guard.
  if (!openWa) return null;
  return {
    config: waGuardConfig(env),
    senderKey: openWa.sessionId,
    timeZones,
    sessionReady: () => openWaSessionReady(openWa),
  };
}

/**
 * The number's promo state for Studio, in the merchant's branch time: the dispatcher sends each promo
 * by its guest's branch, so Studio reads the same clocks (Hermes on #576). With branches in several
 * zones, promos are "in hours" while any branch is, and resume when the first one opens. No zone given
 * reads Jakarta.
 */
/** Where email promos stand against their send hours (ADR-082), for a promo held by them. */
export interface EmailHoursView {
  inHours: boolean;
  resumeTomorrow: boolean;
  /** The hour the next window opens, as Studio writes it ("09.00"). */
  resumeAt: string;
}

/**
 * The email promo send hours now, read the way the dispatcher reads them (QA N1 on #673): the branch
 * zones while WhatsApp is live (its guard carries them), Jakarta otherwise. In hours while any branch is.
 */
export function emailSendHours(now: Date, timeZones: string | readonly string[] = CRM_TIME_ZONE, env: Record<string, string | undefined> = process.env): EmailHoursView {
  const config = waGuardConfig(env);
  const zones = liveWhatsAppGuard(env) ? [...new Set(typeof timeZones === "string" ? [timeZones] : timeZones)] : [CRM_TIME_ZONE];
  if (!zones.length) zones.push(CRM_TIME_ZONE);
  const resume = zones.map((zone) => nextSendStart(config, now, zone)).reduce((first, next) => (next.at < first.at ? next : first));
  return { inHours: zones.some((zone) => inSendHours(config, now, zone)), resumeTomorrow: resume.tomorrow, resumeAt: `${String(config.hours[0]).padStart(2, "0")}.00` };
}

export async function promoGate(
  db: CrmConn,
  now: Date,
  timeZones: string | readonly string[] = CRM_TIME_ZONE,
  env: Record<string, string | undefined> = process.env,
  /** The merchant's own number, when it carries its promos (ADR-091); else the shared one. */
  senderKey?: string,
): Promise<PromoGate | null> {
  const guard = liveWhatsAppGuard(env);
  if (!guard) return null;
  const view = await promoGateView(db, guard.config, senderKey ?? guard.senderKey, now);
  const zones = [...new Set(typeof timeZones === "string" ? [timeZones] : timeZones)];
  if (!zones.length) zones.push(CRM_TIME_ZONE);
  const resume = zones
    .map((zone) => nextSendStart(guard.config, now, zone, { capped: view.capped }))
    .reduce((first, next) => (next.at < first.at ? next : first));
  return {
    paused: view.paused,
    stoppedForDay: view.stoppedForDay,
    capped: view.capped,
    inHours: zones.some((zone) => inSendHours(guard.config, now, zone)),
    resumeTomorrow: resume.tomorrow,
    resumeAt: `${String(guard.config.hours[0]).padStart(2, "0")}.00`,
  };
}

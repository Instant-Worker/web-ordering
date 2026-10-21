import { senderModes } from "./providers";
import { openWaConfig, openWaSessionReady } from "./providers/openwa";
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
export interface WhatsAppGuard {
  config: WaGuardConfig;
  /** The sending number's key: the OpenWA session id. */
  senderKey: string;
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

/** The branch time zone of the customer's latest order, else the merchant's first store, else Jakarta. */
async function customerTimeZone(db: CrmConn, merchantId: string, customerId: string, zones: StoreTimeZones | null): Promise<string> {
  if (!zones) return CRM_TIME_ZONE;
  const last = await db
    .selectFrom("crm_orders")
    .select("store_id")
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .orderBy("ordered_at", "desc")
    .limit(1)
    .executeTakeFirst();
  const storeId = last?.store_id && zones.byStore[last.store_id] ? last.store_id : zones.firstStoreId;
  return (storeId && zones.byStore[storeId]) || CRM_TIME_ZONE;
}

/**
 * Takes the number's next promo turn, inside the caller's claim transaction: returns the id of one
 * due WhatsApp promo to send now, or null. Nothing is taken while the number is paused, has used up
 * today's limit (warm-up included), or is still inside the random gap after the last promo; a promo
 * whose branch is outside send hours waits where it is. A promo taken counts toward today's limit
 * whether or not the send then succeeds, since a failed send may still have reached WhatsApp.
 */
export async function takePromoTurn(trx: CrmTx, guard: WhatsAppGuard, now: Date, scan = 25): Promise<string | null> {
  const { config } = guard;
  const state = await lockSender(trx, guard.senderKey, now);
  if (state.paused_until && state.paused_until > now) return null;
  const today = localDay(now, CRM_TIME_ZONE);
  const firstPromoOn = dayText(state.first_promo_on);
  const count = dayText(state.promo_day) === today ? state.promo_count : 0;
  if (count >= promoDailyLimit(config, firstPromoOn, today)) return null;
  if (state.next_promo_at && state.next_promo_at > now) return null;

  const candidates = await trx
    .selectFrom("crm_messages as m")
    .select(["m.id", "m.merchant_id", "m.customer_id"])
    .where("m.status", "=", "queued")
    .where("m.channel", "=", "whatsapp")
    .where("m.purpose", "=", "marketing")
    .where("m.send_after", "<=", now)
    // A row whose consent was withdrawn must not take a turn: taking one spends a slot of the day and
    // pushes the gap out, and the row is then suppressed at dispatch without ever reaching WhatsApp.
    // BERHENTI (this PR) withdraws consent while a campaign is still queued, so those rows are common.
    // Dispatch still re-checks consent as the second line of defence.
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
    .forUpdate()
    .skipLocked()
    .execute();
  const zones = new Map<string, Promise<StoreTimeZones | null>>();
  let picked: string | null = null;
  for (const message of candidates) {
    if (!zones.has(message.merchant_id)) zones.set(message.merchant_id, guard.timeZones ? guard.timeZones(message.merchant_id) : Promise.resolve(null));
    const zone = await customerTimeZone(trx, message.merchant_id, message.customer_id, await zones.get(message.merchant_id)!);
    if (inSendHours(config, now, zone)) {
      picked = message.id;
      break;
    }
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
  const openWa = openWaConfig(env);
  return {
    config: waGuardConfig(env),
    senderKey: openWa?.sessionId ?? "whatsapp",
    timeZones,
    sessionReady: openWa ? () => openWaSessionReady(openWa) : undefined,
  };
}

/** The number's promo state for Studio, in the merchant's branch time (its first store's zone). */
export async function promoGate(db: CrmConn, now: Date, timeZone: string = CRM_TIME_ZONE, env: Record<string, string | undefined> = process.env): Promise<PromoGate | null> {
  const guard = liveWhatsAppGuard(env);
  if (!guard) return null;
  const view = await promoGateView(db, guard.config, guard.senderKey, now);
  const resume = nextSendStart(guard.config, now, timeZone, { capped: view.capped });
  return {
    paused: view.paused,
    stoppedForDay: view.stoppedForDay,
    capped: view.capped,
    inHours: inSendHours(guard.config, now, timeZone),
    resumeTomorrow: resume.tomorrow,
    resumeAt: `${String(guard.config.hours[0]).padStart(2, "0")}.00`,
  };
}

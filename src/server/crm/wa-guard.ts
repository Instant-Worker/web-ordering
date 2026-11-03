import { CRM_TIME_ZONE } from "./time";

/*
 * The rules that keep WhatsApp from banning the number OpenWA sends from (ADR-071, owner decision of
 * 21 Oct 2026, servana-crm/04-openwa-saja.md). They apply to WhatsApp promos: `crm_messages` with
 * purpose 'marketing', which includes the birthday and lapsed automations. Verification codes,
 * receipts and account messages are never held or counted. The numbers are the owner's; the server
 * can change them through env, the merchant cannot.
 */

type Env = Record<string, string | undefined>;

export interface WaGuardConfig {
  /** The random wait between two promos, in seconds. */
  gapSeconds: [number, number];
  /** Promos per number per day once the number is warmed up. */
  dailyLimit: number;
  /** The daily limit in each of the number's first weeks, in order; after them, `dailyLimit`. */
  warmup: number[];
  /** Promos go out from the first hour up to, not including, the second, in the branch's time. */
  hours: [number, number];
  /** Promos pause when more than this share of WhatsApp sends failed within one hour... */
  failRate: number;
  /** ...counted once the hour has at least this many sends. */
  failMinSample: number;
  /** How long a pause lasts before promos try again. */
  pauseMinutes: number;
}

const DEFAULTS: WaGuardConfig = { gapSeconds: [30, 90], dailyLimit: 200, warmup: [30, 100], hours: [9, 20], failRate: 0.05, failMinSample: 20, pauseMinutes: 60 };

const whole = (text: string | undefined): number | null => (text !== undefined && /^\s*\d+\s*$/.test(text) ? Number(text) : null);

function range(text: string | undefined): [number, number] | null {
  const match = text?.match(/^\s*(\d+)\s*-\s*(\d+)\s*$/);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/**
 * The guard numbers. An override that would loosen a guard past sense (a gap under 30 s, hours that
 * wrap past midnight, a zero limit) is ignored, so a typo in env never switches a guard off.
 */
export function waGuardConfig(env: Env = process.env): WaGuardConfig {
  const config: WaGuardConfig = { ...DEFAULTS, gapSeconds: [...DEFAULTS.gapSeconds], warmup: [...DEFAULTS.warmup], hours: [...DEFAULTS.hours] };
  const limit = whole(env.WA_PROMO_DAILY_LIMIT);
  if (limit !== null && limit > 0) config.dailyLimit = limit;
  const gap = range(env.WA_PROMO_GAP_SECONDS);
  if (gap && gap[0] >= 30 && gap[1] >= gap[0]) config.gapSeconds = gap;
  const hours = range(env.WA_PROMO_HOURS);
  if (hours && hours[0] < hours[1] && hours[1] <= 24) config.hours = hours;
  const warmup = env.WA_PROMO_WARMUP?.split(",").map(whole);
  if (warmup?.length && warmup.every((n): n is number => n !== null && n > 0)) config.warmup = warmup as number[];
  return config;
}

/** The wait before the next promo, a whole number of milliseconds between the gap's ends. */
export function promoGapMs(config: WaGuardConfig, random: () => number = Math.random): number {
  const [min, max] = config.gapSeconds;
  return Math.round((min + random() * (max - min)) * 1000);
}

const DAY_MS = 86_400_000;

/** Today's promo limit for a number that sent its first promo on `firstPromoOn` (null: none yet). */
export function promoDailyLimit(config: WaGuardConfig, firstPromoOn: string | null, today: string): number {
  const days = firstPromoOn ? Math.max(0, Math.round((Date.parse(today) - Date.parse(firstPromoOn)) / DAY_MS)) : 0;
  const week = Math.floor(days / 7);
  return Math.min(config.dailyLimit, config.warmup[week] ?? config.dailyLimit);
}

function zoneOrDefault(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return timeZone;
  } catch {
    return CRM_TIME_ZONE;
  }
}

function localParts(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zoneOrDefault(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

/** The calendar date in the zone, as YYYY-MM-DD. */
export function localDay(now: Date, timeZone: string): string {
  const p = localParts(now, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Whether promos may go out now in the branch's time zone. */
export function inSendHours(config: WaGuardConfig, now: Date, timeZone: string): boolean {
  const { hour } = localParts(now, timeZone);
  return hour >= config.hours[0] && hour < config.hours[1];
}

/**
 * When promos start again, for Studio's status: today's opening hour while it is still ahead, else
 * tomorrow's. A day that reached its limit always starts again tomorrow.
 */
export function nextSendStart(config: WaGuardConfig, now: Date, timeZone: string, { capped = false } = {}): { at: Date; tomorrow: boolean } {
  const p = localParts(now, timeZone);
  // Indonesian zones keep no daylight saving, so one offset holds for the whole day.
  const offsetMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(now.getTime() / 60_000) * 60_000;
  const tomorrow = capped || p.hour >= config.hours[0];
  const at = new Date(Date.UTC(p.year, p.month - 1, p.day + (tomorrow ? 1 : 0), config.hours[0]) - offsetMs);
  return { at, tomorrow };
}

/**
 * Whether the last hour's WhatsApp sends call for a pause: above the failure share once there are
 * enough sends to judge, or, in a quiet hour, at least three failures that are most of the sends.
 */
export function shouldPausePromos(config: WaGuardConfig, attempts: number, failures: number): boolean {
  if (attempts <= 0 || failures <= 0) return false;
  if (attempts >= config.failMinSample) return failures / attempts > config.failRate;
  return failures >= 3 && failures / attempts > 0.5;
}

/** The system line under every WhatsApp promo (PM CRM, 21 Oct). The owner cannot edit or remove it. */
export const PROMO_STOP_LINE = "Balas BERHENTI kalau tidak mau terima promo lagi.";

/** The promo as it leaves: the owner's text, then the stop line on its own paragraph, once. */
export function withStopLine(body: string): string {
  const text = body.trimEnd();
  if (text.endsWith(PROMO_STOP_LINE)) return text;
  return `${text}\n\n${PROMO_STOP_LINE}`;
}

const STOP_WORDS = new Set(["BERHENTI", "STOP", "STOP PROMO"]);
const STOP_ALL_WORDS = new Set(["STOP SEMUA"]);

/** A message reduced to what a keyword is compared on: upper case, punctuation and emoji gone, one space between words. */
export function keywordOf(text: string): string {
  return text
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .join(" ");
}

/** Whether a guest's reply asks to stop promos (and, for STOP SEMUA, account messages too): the keyword alone, give or take case, spaces, punctuation and emoji. */
export function isStopKeyword(text: string): boolean {
  const words = keywordOf(text);
  return STOP_WORDS.has(words) || STOP_ALL_WORDS.has(words);
}

/** STOP SEMUA: promos and account messages stop; only a verification code the guest asks for still comes (#625). */
export function isStopAllKeyword(text: string): boolean {
  return STOP_ALL_WORDS.has(keywordOf(text));
}

/** The one reply to STOP SEMUA (PM text, #625). */
export const STOP_ALL_REPLY = "Baik, kami tidak akan mengirim pesan lagi ke nomor ini, kecuali kode verifikasi yang Anda minta.";

/** The one reply to BERHENTI (system text), naming every merchant whose promos stopped. */
export function stopReply(senders: string | readonly string[]): string {
  const names = typeof senders === "string" ? [senders] : [...senders];
  const joined = names.length > 1 ? `${names.slice(0, -1).join(", ")} dan ${names[names.length - 1]}` : (names[0] ?? "kami");
  return `Baik, Anda tidak akan menerima promo lagi dari ${joined}.`;
}

import type { Locale } from "./copy";
import type { PickupSlot } from "@/types/ordering";

/*
 * Showing pickup slots of a scheduled takeaway order (ADR-043) to the guest. The server computes the
 * slots and checks the one sent back; this only groups and labels them, always in the store's zone.
 */

export interface PickupDay {
  date: string;
  slots: PickupSlot[];
}

export function groupSlotsByDay(slots: readonly PickupSlot[]): PickupDay[] {
  const days: PickupDay[] = [];
  for (const slot of slots) {
    const last = days.at(-1);
    if (last?.date === slot.date) last.slots.push(slot);
    else days.push({ date: slot.date, slots: [slot] });
  }
  return days;
}

const intlLocale = (locale: Locale) => (locale === "id" ? "id-ID" : "en-GB");

/** Today's date (YYYY-MM-DD) at the store. */
export function storeToday(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The store's local dates are read as UTC, so the guest's own zone cannot shift them. */
const dateFormat = (date: string, locale: Locale, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(intlLocale(locale), { ...options, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

/** A local date as "7 Okt" / "7 Oct", under the day's name on its chip. */
export function shortDate(date: string, locale: Locale): string {
  return dateFormat(date, locale, { day: "numeric", month: "short" });
}

/**
 * The heading of a day chip: "Hari ini", "Besok", or the weekday ("Sabtu" / "Saturday"). Chip use
 * only: a weekday alone is ambiguous once pre-order reaches a week ahead, so it is always shown with
 * `shortDate` under it. Anywhere else, use `dayLabel`.
 */
export function dayChipName(date: string, today: string, locale: Locale, words: { today: string; tomorrow: string }): string {
  if (date === today) return words.today;
  const next = new Date(`${today}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  if (date === next.toISOString().slice(0, 10)) return words.tomorrow;
  return dateFormat(date, locale, { weekday: "long" });
}

/** A day on its own, with its date: "Hari ini, 6 Okt", "Besok, 7 Okt", "Sabtu, 10 Okt". */
export function dayLabel(date: string, today: string, locale: Locale, words: { today: string; tomorrow: string }): string {
  return `${dayChipName(date, today, locale, words)}, ${shortDate(date, locale)}`;
}

/** A pickup time as the guest reads it, in the store's zone: "09.00, Rabu 7 Okt" / "09:00, Wednesday 7 Oct". */
export function formatPickup(at: string | Date, timeZone: string, locale: Locale): string {
  const when = new Date(at);
  const time = new Intl.DateTimeFormat(intlLocale(locale), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(when);
  const day = new Intl.DateTimeFormat(intlLocale(locale), { weekday: "long", day: "numeric", month: "short", timeZone }).format(when);
  return `${time}, ${day.replace(",", "")}`;
}

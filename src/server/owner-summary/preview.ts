import "server-only";
import type { Kysely } from "kysely";
import { buildSummary, type SummaryContent } from "@/lib/owner-summary/content";
import { addDays, latestBusinessDate, type SendOffset } from "@/lib/owner-summary/schedule";
import { senderModes, whatsAppNeedsTemplate, whatsAppProvider, type SenderMode, type WhatsAppProvider } from "@/server/crm/messaging";
import type { DB } from "@/server/db/types";
import { loadSummaryFacts, merchantClock, studioBaseUrl } from "./facts";
import { storedSummary } from "./job";
import { getSetting, type SummarySetting } from "./settings";

type Env = Record<string, string | undefined>;

export interface WhatsAppConnection {
  mode: SenderMode;
  provider: WhatsAppProvider;
  /** The approved summary template is set: the daily summary and "Kirim contoh" can go out. */
  summaryTemplateReady: boolean;
  /** The approved confirmation template is set: a new recipient can be asked to agree. */
  consentTemplateReady: boolean;
  /** Summaries really reach WhatsApp. */
  connected: boolean;
}

export function whatsAppConnection(env: Env = process.env): WhatsAppConnection {
  const mode = senderModes(env).whatsapp;
  // OpenWA sends the text itself, so it needs no approved template (ADR-073).
  const free = !whatsAppNeedsTemplate(env);
  const summaryTemplateReady = free || Boolean(env.OWNER_SUMMARY_WHATSAPP_TEMPLATE?.trim());
  const consentTemplateReady = free || Boolean(env.OWNER_SUMMARY_CONSENT_WHATSAPP_TEMPLATE?.trim());
  return { mode, provider: whatsAppProvider(env), summaryTemplateReady, consentTemplateReady, connected: mode === "live" && summaryTemplateReady };
}

const KEPT = "Ringkasan tetap dibuat setiap hari dan bisa dibaca di sini.";

/** The banner over the page: what is not set up yet, naming the template that is actually missing. */
export function connectionNote(connection: WhatsAppConnection): string | null {
  if (connection.mode === "live") {
    const { summaryTemplateReady: summary, consentTemplateReady: consent } = connection;
    if (summary && consent) return null;
    if (!summary && !consent) return `WhatsApp tersambung, tetapi template ringkasan dan template konfirmasi belum diatur. ${KEPT}`;
    if (!summary) return `WhatsApp tersambung, tetapi template ringkasan belum diatur, jadi ringkasan dan contoh belum bisa dikirim. ${KEPT}`;
    return "WhatsApp tersambung, tetapi template konfirmasi belum diatur, jadi penerima baru belum mendapat pesan untuk menyetujui. Penerima yang sudah setuju tetap menerima ringkasan.";
  }
  const base = `WhatsApp belum tersambung. ${KEPT} Pengiriman mulai setelah akun WhatsApp bisnis disambungkan.`;
  return connection.mode === "fake" ? `${base} Mode uji: pesan ditandai terkirim tanpa benar-benar keluar.` : base;
}

/** Why "Kirim contoh" cannot send a summary now, or null when it can. */
export function sampleBlockedReason(connection: WhatsAppConnection): string | null {
  if (connection.connected) return null;
  if (connection.mode === "live") return "Belum bisa dikirim karena template ringkasan belum diatur.";
  return "Belum bisa dikirim karena WhatsApp belum tersambung.";
}

export interface SummaryPreview {
  setting: SummarySetting;
  timeZone: string;
  /** The business date shown: the latest whose send time has passed. */
  date: string;
  content: SummaryContent;
  /** When the job built it; null when it is worked out now from the current figures. */
  builtAt: Date | null;
  /** When the next summary goes out, as an offset of its business date. */
  next: { date: string; offset: SendOffset };
}

/** What Studio shows: the message as the job built it for the latest date, else built now the same way. */
export async function summaryPreview(db: Kysely<DB>, merchantId: string, now = new Date(), env: Env = process.env): Promise<SummaryPreview> {
  const setting = await getSetting(db, merchantId);
  const clock = await merchantClock(db, merchantId, setting.sendTime);
  const date = latestBusinessDate(now, clock.timeZone, clock.offsetFor);
  const stored = await storedSummary(db, merchantId, date);
  const content = stored ?? buildSummary(await loadSummaryFacts(db, merchantId, date, studioBaseUrl(env)));
  const nextDate = addDays(date, 1);
  return { setting, timeZone: clock.timeZone, date, content, builtAt: stored?.builtAt ?? null, next: { date: nextDate, offset: clock.offsetFor(nextDate) } };
}

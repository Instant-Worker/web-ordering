import "server-only";
import type { Kysely } from "kysely";
import { buildSummary, type SummaryContent } from "@/lib/owner-summary/content";
import { addDays, latestBusinessDate, type SendOffset } from "@/lib/owner-summary/schedule";
import { senderModes, whatsAppProvider, type SenderMode } from "@/server/crm/messaging";
import type { DB } from "@/server/db/types";
import { loadSummaryFacts, merchantClock, studioBaseUrl } from "./facts";
import { storedSummary } from "./job";
import { getSetting, type SummarySetting } from "./settings";

type Env = Record<string, string | undefined>;

export interface WhatsAppConnection {
  mode: SenderMode;
  provider: "qontak" | "meta";
  /** The approved summary template is set, so a live message can go out. */
  templateReady: boolean;
  /** Messages really reach WhatsApp. */
  connected: boolean;
}

export function whatsAppConnection(env: Env = process.env): WhatsAppConnection {
  const mode = senderModes(env).whatsapp;
  const templateReady = Boolean(env.OWNER_SUMMARY_WHATSAPP_TEMPLATE?.trim() && env.OWNER_SUMMARY_CONSENT_WHATSAPP_TEMPLATE?.trim());
  return { mode, provider: whatsAppProvider(env), templateReady, connected: mode === "live" && templateReady };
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

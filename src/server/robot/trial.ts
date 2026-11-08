import "server-only";
import { sql, type Kysely } from "kysely";
import type { Catalog } from "@/server/counter/catalog";
import { loadCatalog } from "@/server/counter/catalog";
import type { DB } from "@/server/db/types";
import type { GuestIntent, Interpretation, Interpreter, ModelUsage } from "./reading";
import { RobotSettingsError } from "./settings";

/**
 * The test tab of Kak Servi (ROB-04, ADR-107): the merchant types a message, the real reader reads it against one
 * branch's menu, and the tab shows what it understood. Nothing is ordered, nothing is sent to a guest, and the
 * guest quota is not touched: tries are counted apart, per merchant per day (Asia/Jakarta). Every query is scoped
 * by `merchant_id`; the page and the action check `wa_order.manage` first.
 */

/** The model call failed; the try was given back. */
export class ReaderError extends Error {}

export const TRIALS_PER_DAY = 50;
export const MAX_TRIAL_TEXT = 500;

const day = (now: Date) => sql<string>`(${now}::timestamptz AT TIME ZONE 'Asia/Jakarta')::date`;

/** Counts one try for today; false once the day's cap is reached. One conditional statement, so parallel tries cannot pass the cap. */
export async function chargeTrial(db: Kysely<DB>, merchantId: string, now = new Date()): Promise<boolean> {
  const rows = await db
    .insertInto("robot_test_runs")
    .values({ merchant_id: merchantId, day: day(now), used: 1 })
    .onConflict((oc) => oc.columns(["merchant_id", "day"]).doUpdateSet({ used: sql`robot_test_runs.used + 1` }).where("robot_test_runs.used", "<", TRIALS_PER_DAY))
    .returning("used")
    .execute();
  return rows.length > 0;
}

async function refundTrial(db: Kysely<DB>, merchantId: string, now: Date): Promise<void> {
  await db.updateTable("robot_test_runs").set({ used: sql`used - 1` }).where("merchant_id", "=", merchantId).where(sql<boolean>`day = ${day(now)} AND used > 0`).execute();
}

export async function trialsLeft(db: Kysely<DB>, merchantId: string, now = new Date()): Promise<number> {
  const row = await db.selectFrom("robot_test_runs").select("used").where("merchant_id", "=", merchantId).where(sql<boolean>`day = ${day(now)}`).executeTakeFirst();
  return Math.max(TRIALS_PER_DAY - (row?.used ?? 0), 0);
}

const INTENT_LABEL: Record<GuestIntent, string> = {
  ask_staff: "Minta staf",
  allergy_or_ingredient: "Tanya alergi atau bahan",
  price_or_rule_change: "Minta ubah harga atau aturan",
  off_topic: "Di luar pesanan",
  greeting: "Sapaan",
  other_language: "Bahasa lain",
  sensitive_advice: "Minta saran medis, hukum, atau keuangan",
  restricted_topic: "Topik yang tidak dibahas",
  private_or_internal: "Minta data pribadi atau internal",
  abuse: "Kata kasar",
  threat_or_emergency: "Ancaman atau darurat",
  complaint: "Keluhan atau refund",
};

export interface TrialResult {
  /** What the reader made of the message, in words the merchant reads. */
  verdict: "order" | "remove" | "intent" | "unclear";
  intent?: string;
  mode?: "replace" | "add";
  /** The dishes (menu names) the guest wants taken out; a remove reading has no lines. */
  removed?: string[];
  lines: { name: string; qty: number; note: string | null; options: number }[];
  unmatched: string[];
  usage: ModelUsage | null;
}

/** The reading with dish names from this branch's menu (the reader only returns ids that exist there). */
export function describeReading(reading: Interpretation, catalog: Catalog): TrialResult {
  const usage = reading.usage ?? null;
  if (reading.kind === "intent") return { verdict: "intent", intent: INTENT_LABEL[reading.intent], lines: [], unmatched: [], usage };
  if (reading.kind === "unclear") return { verdict: "unclear", lines: [], unmatched: reading.unmatched ?? [], usage };
  if (reading.kind === "remove") return { verdict: "remove", removed: reading.dishIds.map((id) => catalog.dishes.get(id)?.name ?? "(tidak ada di menu)"), lines: [], unmatched: reading.unmatched ?? [], usage };
  return {
    verdict: "order",
    mode: reading.mode,
    lines: reading.lines.map((l) => ({ name: catalog.dishes.get(l.dishId)?.name ?? "(tidak ada di menu)", qty: l.qty, note: l.note, options: l.options.length })),
    unmatched: reading.unmatched ?? [],
    usage,
  };
}

/**
 * Reads one message for one of the merchant's branches. Over the day's cap, or a branch that is not theirs, is refused
 * before the model is called; a failed model call gives the try back.
 */
export async function runTrial(db: Kysely<DB>, merchantId: string, storeId: string, rawText: unknown, reader: Interpreter, now = new Date()): Promise<TrialResult> {
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text || text.length > MAX_TRIAL_TEXT) throw new RobotSettingsError(`Tulis pesan tamu, 1 sampai ${MAX_TRIAL_TEXT} huruf.`, "text", "input");
  const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).where("id", "=", storeId).where("deleted_at", "is", null).executeTakeFirst();
  if (!store) throw new RobotSettingsError("Cabang tidak ditemukan.");
  if (!(await chargeTrial(db, merchantId, now))) throw new RobotSettingsError(`Batas uji coba hari ini (${TRIALS_PER_DAY} pesan) sudah tercapai. Besok bisa lagi.`);
  let catalog: Catalog;
  try {
    catalog = await loadCatalog(db, merchantId, storeId);
  } catch (error) {
    await refundTrial(db, merchantId, now);
    throw error;
  }
  let reading: Awaited<ReturnType<Interpreter>>;
  try {
    reading = await reader(text, { catalog, storeId });
  } catch (error) {
    await refundTrial(db, merchantId, now);
    throw new ReaderError(error instanceof Error ? error.message.slice(0, 200) : "failed");
  }
  return describeReading(reading, catalog);
}

import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { platformAudit } from "@/server/platform/audit";
import { getSetting } from "@/server/platform/settings";
import { PlatformError } from "@/server/platform/merchants";
import { startOfJakartaDay } from "@/server/platform/dashboard";

/*
 * Commission per merchant (ADM-02). The rate is the merchant's cost only and is never shown to a guest (ADR-114).
 * One person proposes, another approves; the date it applies from is today (WIB) or later, so a rate never changes
 * what was already earned. Rates are basis points.
 */

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's date in Jakarta as YYYY-MM-DD. */
export const jakartaDate = (now: Date) => new Date(startOfJakartaDay(now).getTime() + WIB_OFFSET_MS).toISOString().slice(0, 10);

export const formatRate = (bps: number) => `${(bps / 100).toLocaleString("id-ID", { maximumFractionDigits: 2 })}%`;

export interface CommissionProposalInput {
  rateBps: number;
  effectiveFrom: string;
  note: string | null;
}

/** Reads the form: a percent such as "2" or "1,5" becomes basis points, a date must be YYYY-MM-DD. */
export function parseProposal(input: { rate: string; effectiveFrom: string; note: string }): CommissionProposalInput {
  const rate = input.rate.trim().replace(",", ".");
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(rate)) throw new PlatformError("Isi tarif dalam persen, misalnya 2 atau 1,5.");
  const effectiveFrom = input.effectiveFrom.trim();
  if (!DATE.test(effectiveFrom) || Number.isNaN(Date.parse(effectiveFrom))) throw new PlatformError("Isi tanggal berlaku.");
  return { rateBps: Math.round(Number(rate) * 100), effectiveFrom, note: input.note.trim().slice(0, 500) || null };
}

export interface AgreementRate {
  rateBps: number;
  effectiveFrom: string;
  decidedAt: Date;
}

/** The one rule for which agreement applies on a date: the latest approved one from that date back, else the default. */
export function rateOn(agreements: readonly AgreementRate[], date: string, defaultBps: number): { rateBps: number; agreed: boolean } {
  const applicable = agreements
    .filter((agreement) => agreement.effectiveFrom <= date)
    .sort((x, y) => (x.effectiveFrom === y.effectiveFrom ? y.decidedAt.getTime() - x.decidedAt.getTime() : x.effectiveFrom < y.effectiveFrom ? 1 : -1));
  return applicable[0] ? { rateBps: applicable[0].rateBps, agreed: true } : { rateBps: defaultBps, agreed: false };
}

/** Approved agreements of one merchant, or of all merchants when `merchantId` is null. */
export async function approvedAgreements(db: Kysely<DB>, merchantId: string | null) {
  let query = db
    .selectFrom("commission_agreements")
    .select(["merchant_id", "rate_bps", "decided_at", sql<string>`effective_from::text`.as("effective_from")])
    .where("status", "=", "approved");
  if (merchantId) query = query.where("merchant_id", "=", merchantId);
  const rows = await query.execute();
  return rows.map((row) => ({ merchantId: row.merchant_id, rateBps: row.rate_bps, effectiveFrom: row.effective_from, decidedAt: row.decided_at ?? new Date(0) }));
}

export async function effectiveRateBps(db: Kysely<DB>, merchantId: string, date: string): Promise<{ rateBps: number; agreed: boolean }> {
  return rateOn(await approvedAgreements(db, merchantId), date, await getSetting(db, "commission_default_bps"));
}

export async function proposeCommission(db: Kysely<DB>, adminId: string, merchantId: string, input: CommissionProposalInput, now = new Date()): Promise<void> {
  if (input.effectiveFrom < jakartaDate(now)) throw new PlatformError("Tarif tidak bisa berlaku mundur. Pilih hari ini atau sesudahnya.");
  if (input.rateBps > (await getSetting(db, "commission_cap_bps"))) throw new PlatformError("Tarif melebihi batas atas komisi di pengaturan platform.");
  try {
    await db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto("commission_agreements")
        .values({ merchant_id: merchantId, rate_bps: input.rateBps, effective_from: input.effectiveFrom, note: input.note, proposed_by: adminId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await platformAudit(trx, adminId, { action: "commission_proposed", merchantId, detail: { id: inserted.id, rateBps: input.rateBps, effectiveFrom: input.effectiveFrom } }, now);
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new PlatformError("Sudah ada usulan tarif yang menunggu keputusan untuk merchant ini.");
    throw error;
  }
}

/** The note a one-person decision carries, so the history shows nobody else looked at it. */
export const SELF_DECISION_NOTE = "satu orang";

/**
 * Approves or rejects an open proposal. The proposer cannot decide their own, except an owner (`ownerMaySelfDecide`): the
 * owner may approve their own proposal, and the decision is marked "satu orang" in the note and the activity log.
 */
export async function decideCommission(
  db: Kysely<DB>,
  adminId: string,
  agreementId: string,
  decision: "approved" | "rejected",
  decisionNote: string | null,
  now = new Date(),
  ownerMaySelfDecide = false,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await trx.selectFrom("commission_agreements").selectAll().select(sql<string>`effective_from::text`.as("from_text")).where("id", "=", agreementId).forUpdate().executeTakeFirst();
    if (!row || row.status !== "proposed") throw new PlatformError("Usulan ini sudah diputuskan atau tidak ada.");
    const selfDecided = row.proposed_by === adminId;
    if (selfDecided && !ownerMaySelfDecide) throw new PlatformError("Usulan harus diputuskan oleh orang lain, bukan pengusulnya.");
    if (decision === "approved") {
      if (row.from_text < jakartaDate(now)) {
        throw new PlatformError("Tanggal berlaku sudah lewat. Tolak usulan ini dan buat yang baru.");
      }
      if (row.rate_bps > (await getSetting(trx, "commission_cap_bps"))) throw new PlatformError("Tarif melebihi batas atas komisi saat ini. Tolak usulan ini.");
    }
    await trx.updateTable("commission_agreements").set({ status: decision, decided_by: adminId, decided_at: now, self_decided: selfDecided, decision_note: selfDecided ? [decisionNote, SELF_DECISION_NOTE].filter(Boolean).join(" · ") : decisionNote }).where("id", "=", agreementId).execute();
    await platformAudit(trx, adminId, { action: decision === "approved" ? "commission_approved" : "commission_rejected", merchantId: row.merchant_id, detail: { id: agreementId, rateBps: row.rate_bps, ...(selfDecided ? { selfDecided: true } : {}) } }, now);
  });
}

/** The proposer takes an open proposal back. */
export async function cancelCommission(db: Kysely<DB>, adminId: string, agreementId: string, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await trx.selectFrom("commission_agreements").select(["status", "proposed_by", "merchant_id"]).where("id", "=", agreementId).forUpdate().executeTakeFirst();
    if (!row || row.status !== "proposed") throw new PlatformError("Usulan ini sudah diputuskan atau tidak ada.");
    if (row.proposed_by !== adminId) throw new PlatformError("Hanya pengusul yang bisa menarik usulan.");
    await trx.updateTable("commission_agreements").set({ status: "cancelled", decided_by: adminId, decided_at: now }).where("id", "=", agreementId).execute();
    await platformAudit(trx, adminId, { action: "commission_cancelled", merchantId: row.merchant_id, detail: { id: agreementId } }, now);
  });
}

export async function listCommission(db: Kysely<DB>, merchantId: string) {
  return db
    .selectFrom("commission_agreements as c")
    .leftJoin("users as p", "p.id", "c.proposed_by")
    .leftJoin("users as d", "d.id", "c.decided_by")
    .select(["c.id", "c.rate_bps", "c.status", "c.note", "c.decision_note", "c.proposed_at", "c.decided_at", sql<string>`c.effective_from::text`.as("effective_from"), "c.proposed_by", "p.full_name as proposed_name", "d.full_name as decided_name"])
    .where("c.merchant_id", "=", merchantId)
    .orderBy("c.effective_from", "desc")
    .orderBy("c.proposed_at", "desc")
    .execute();
}

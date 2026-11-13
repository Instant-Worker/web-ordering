import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { realOrder } from "@/server/order/test-orders";
import { platformAudit } from "@/server/platform/audit";
import { approvedAgreements, rateOn } from "@/server/platform/commission";
import { PlatformError } from "@/server/platform/merchants";
import { getSetting } from "@/server/platform/settings";

/*
 * The monthly statement (ADM-05): per merchant, the online payments a gateway settled in a Jakarta month, the refunds
 * that succeeded in it, and the commission on the difference. Each day uses the rate that applied that day, so a
 * rate change never reaches back. Assumption, to confirm with the owner: refunds reduce the base ("tanpa refund").
 */

export interface DayFigures {
  date: string;
  gross: number;
  refunds: number;
}

export interface Statement {
  merchantId: string;
  merchantName: string;
  gross: number;
  refunds: number;
  base: number;
  commission: number;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const parseMonth = (value: string | undefined): string | null => (value && MONTH.test(value) ? value : null);

/** The commission of a month: each day's net times that day's rate, rounded once at the end (half up). */
export function commissionFor(days: readonly DayFigures[], rateOfDay: (date: string) => number): number {
  const scaled = days.reduce((sum, day) => sum + (day.gross - day.refunds) * rateOfDay(day.date), 0);
  return Math.max(0, Math.floor((scaled + 5000) / 10000));
}

const nextMonth = (month: string) => {
  const [year, m] = month.split("-").map(Number);
  return m === 12 ? `${year + 1}-01-01` : `${year}-${String(m + 1).padStart(2, "0")}-01`;
};
const dayOf = (column: string) => sql<string>`(${sql.ref(column)} AT TIME ZONE 'Asia/Jakarta')::date::text`;

export async function monthlyStatements(db: Kysely<DB>, month: string): Promise<Statement[]> {
  const from = `${month}-01`;
  const to = nextMonth(month);
  const start = sql<Date>`(${from}::date)::timestamp AT TIME ZONE 'Asia/Jakarta'`;
  const end = sql<Date>`(${to}::date)::timestamp AT TIME ZONE 'Asia/Jakarta'`;
  const [paid, refunded, agreements, defaultBps] = await Promise.all([
    db
      .selectFrom("payments as p")
      .innerJoin("orders as o", "o.id", "p.order_id")
      .innerJoin("merchants as m", "m.id", "o.merchant_id")
      .select(["o.merchant_id", "m.name", dayOf("p.paid_at").as("day"), sql<string>`SUM(p.amount)`.as("total")])
      .where("p.status", "=", "paid")
      .where("p.integration_id", "is not", null)
      .where("p.paid_at", ">=", start)
      .where("p.paid_at", "<", end)
      .where(realOrder("o"))
      .groupBy(["o.merchant_id", "m.name", dayOf("p.paid_at")])
      .execute(),
    db
      .selectFrom("refunds as r")
      .innerJoin("payments as p", "p.id", "r.payment_id")
      .innerJoin("orders as o", "o.id", "p.order_id")
      .innerJoin("merchants as m", "m.id", "o.merchant_id")
      .select(["o.merchant_id", "m.name", dayOf("r.completed_at").as("day"), sql<string>`SUM(r.amount)`.as("total")])
      .where("r.status", "=", "succeeded")
      .where("p.integration_id", "is not", null)
      .where("r.completed_at", ">=", start)
      .where("r.completed_at", "<", end)
      .where(realOrder("o"))
      .groupBy(["o.merchant_id", "m.name", dayOf("r.completed_at")])
      .execute(),
    approvedAgreements(db, null),
    getSetting(db, "commission_default_bps"),
  ]);
  const byMerchant = new Map<string, { name: string; days: Map<string, DayFigures> }>();
  const slot = (merchantId: string, name: string, date: string) => {
    const merchant = byMerchant.get(merchantId) ?? { name, days: new Map() };
    byMerchant.set(merchantId, merchant);
    const day = merchant.days.get(date) ?? { date, gross: 0, refunds: 0 };
    merchant.days.set(date, day);
    return day;
  };
  for (const row of paid) slot(row.merchant_id, row.name, row.day).gross += Number(row.total);
  for (const row of refunded) slot(row.merchant_id, row.name, row.day).refunds += Number(row.total);
  return [...byMerchant.entries()]
    .map(([merchantId, { name, days }]) => {
      const mine = agreements.filter((agreement) => agreement.merchantId === merchantId);
      const figures = [...days.values()];
      const gross = figures.reduce((sum, day) => sum + day.gross, 0);
      const refunds = figures.reduce((sum, day) => sum + day.refunds, 0);
      return { merchantId, merchantName: name, gross, refunds, base: gross - refunds, commission: commissionFor(figures, (date) => rateOn(mine, date, defaultBps).rateBps) };
    })
    .sort((a, b) => b.commission - a.commission || a.merchantName.localeCompare(b.merchantName));
}

/** Makes (or remakes) the draft invoice of a merchant's month from the statement. An issued invoice is not touched. */
export async function draftInvoice(db: Kysely<DB>, adminId: string, merchantId: string, month: string, now = new Date()): Promise<void> {
  const statement = (await monthlyStatements(db, month)).find((row) => row.merchantId === merchantId);
  // A month with only refunds of earlier sales has nothing to bill. Known limit (phase 1): that refund is not carried into
  // a later month, so the commission on the earlier sale is not corrected.
  if (!statement || statement.gross === 0) throw new PlatformError("Merchant ini tidak punya pembayaran online di bulan itu.");
  try {
    await makeDraft(db, adminId, merchantId, month, statement, now);
  } catch (error) {
    // Two clicks at once: the second meets the unique index of the first.
    if ((error as { code?: string }).code === "23505") throw new PlatformError("Draf bulan ini baru saja dibuat. Muat ulang halaman.");
    throw error;
  }
}

async function makeDraft(db: Kysely<DB>, adminId: string, merchantId: string, month: string, statement: Statement, now: Date): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const live = await trx.selectFrom("platform_invoices").select(["id", "status"]).where("merchant_id", "=", merchantId).where("period", "=", sql<Date>`${`${month}-01`}::date`).where("status", "<>", "void").forUpdate().executeTakeFirst();
    if (live && live.status !== "draft") throw new PlatformError("Tagihan bulan ini sudah terbit. Batalkan dulu bila perlu membuat ulang.");
    const figures = { gross: statement.gross, refunds: statement.refunds, base: statement.base, commission: statement.commission };
    if (live) await trx.updateTable("platform_invoices").set({ ...figures, created_by: adminId }).where("id", "=", live.id).execute();
    else await trx.insertInto("platform_invoices").values({ merchant_id: merchantId, period: sql<Date>`${`${month}-01`}::date`, ...figures, created_by: adminId, created_at: now }).execute();
    await platformAudit(trx, adminId, { action: "invoice_drafted", merchantId, detail: { month, ...figures } }, now);
  });
}

const NEXT = { issue: { from: "draft", to: "issued", column: "issued_at", action: "invoice_issued" }, pay: { from: "issued", to: "paid", column: "paid_at", action: "invoice_paid" }, void: { from: null, to: "void", column: "voided_at", action: "invoice_voided" } } as const;

/** Moves an invoice along: draft to issued, issued to paid, and a draft or issued one can be voided. */
export async function moveInvoice(db: Kysely<DB>, adminId: string, invoiceId: string, step: keyof typeof NEXT, now = new Date()): Promise<void> {
  const rule = NEXT[step];
  await db.transaction().execute(async (trx) => {
    const row = await trx.selectFrom("platform_invoices").select(["status", "merchant_id"]).where("id", "=", invoiceId).forUpdate().executeTakeFirst();
    const allowed = rule.from ? row?.status === rule.from : row?.status === "draft" || row?.status === "issued";
    if (!row || !allowed) throw new PlatformError("Status tagihan tidak mengizinkan langkah ini.");
    await trx.updateTable("platform_invoices").set({ status: rule.to, [rule.column]: now }).where("id", "=", invoiceId).execute();
    await platformAudit(trx, adminId, { action: rule.action, merchantId: row.merchant_id, detail: { id: invoiceId } }, now);
  });
}

export async function listInvoices(db: Kysely<DB>, month: string) {
  const rows = await db
    .selectFrom("platform_invoices")
    .select(["id", "merchant_id", "status", "commission", sql<string>`period::text`.as("period")])
    .where("period", "=", sql<Date>`${`${month}-01`}::date`)
    .where("status", "<>", "void")
    .execute();
  return rows.map((row) => ({ ...row, commission: Number(row.commission) }));
}

import { sql } from "kysely";
import { addMonths } from "./dates";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { CrmError } from "./errors";
import { isVerified } from "./customers";
import { ensureProgram, type Program } from "./program";

export type CreditKind = "earn" | "bonus" | "restore" | "adjust";
export type DebitKind = "redeem" | "expire" | "reverse" | "adjust";

/** How long points held at checkout stay held; matches the payment timeout (ordering decision). */
export const POINT_HOLD_MINUTES = 15;

export { addMonths };

async function lockCustomer(trx: CrmTx, merchantId: string, customerId: string) {
  const row = await trx
    .selectFrom("crm_customers")
    .select(["id", "status"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", customerId)
    .forUpdate()
    .executeTakeFirst();
  if (!row || row.status !== "active") throw new CrmError("Pelanggan tidak ditemukan.", "not_found");
}

export async function refreshBalance(trx: CrmConn, customerId: string): Promise<number> {
  const row = await trx
    .updateTable("crm_customers")
    .set({
      points_balance: sql`(SELECT coalesce(sum(points_remaining), 0) FROM crm_point_lots WHERE customer_id = ${customerId})`,
    })
    .where("id", "=", customerId)
    .returning("points_balance")
    .executeTakeFirstOrThrow();
  return toInt(row.points_balance);
}

interface CreditInput {
  merchantId: string;
  customerId: string;
  kind: CreditKind;
  points: number;
  idempotencyKey: string;
  crmOrderId?: string | null;
  reference?: string | null;
  note?: string | null;
  createdBy?: string | null;
  now: Date;
  expiresAt: Date;
}

/** Adds points as a new lot. A repeated idempotency key returns the first transaction. */
export async function creditPoints(trx: CrmTx, input: CreditInput): Promise<{ transactionId: string; duplicate: boolean }> {
  if (!Number.isInteger(input.points) || input.points <= 0) throw new CrmError("Jumlah poin harus lebih dari 0.");
  const existing = await trx
    .selectFrom("crm_point_transactions")
    .select("id")
    .where("merchant_id", "=", input.merchantId)
    .where("idempotency_key", "=", input.idempotencyKey)
    .executeTakeFirst();
  if (existing) return { transactionId: existing.id, duplicate: true };
  const tx = await trx
    .insertInto("crm_point_transactions")
    .values({
      merchant_id: input.merchantId,
      customer_id: input.customerId,
      kind: input.kind,
      points: input.points,
      status: "posted",
      crm_order_id: input.crmOrderId ?? null,
      reference: input.reference ?? null,
      idempotency_key: input.idempotencyKey,
      note: input.note ?? null,
      created_by: input.createdBy ?? null,
      created_at: input.now,
      posted_at: input.now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await trx
    .insertInto("crm_point_lots")
    .values({
      merchant_id: input.merchantId,
      customer_id: input.customerId,
      earn_transaction_id: tx.id,
      points_earned: input.points,
      points_remaining: input.points,
      expires_at: input.expiresAt,
      created_at: input.now,
    })
    .execute();
  await refreshBalance(trx, input.customerId);
  return { transactionId: tx.id, duplicate: false };
}

interface DebitInput {
  merchantId: string;
  customerId: string;
  kind: DebitKind;
  points: number;
  idempotencyKey: string;
  /** Take what is there instead of refusing when the balance is short (reversals after a refund). */
  allowPartial?: boolean;
  /** Lots to draw first, such as the lot the refunded order earned. */
  preferLotTransactionId?: string | null;
  holdUntil?: Date | null;
  crmOrderId?: string | null;
  reference?: string | null;
  note?: string | null;
  /** The programme's unit, for a shortfall note: stempel in stamp mode (#557 QA S4). */
  unit?: "poin" | "stempel";
  createdBy?: string | null;
  now: Date;
}

/**
 * Takes points from open lots, the ones expiring first first. Returns how many were taken, which is
 * less than asked only with allowPartial. What could not be taken is added to the caller's note
 * ("Poin kurang N"), so the member's points history shows it (R-STU-16-17, #370). A reversal that finds
 * nothing to take still writes its row, with 0 points: the balance never goes below 0, and the history
 * still shows the refund.
 */
export async function debitPoints(trx: CrmTx, input: DebitInput): Promise<{ transactionId: string | null; taken: number; duplicate: boolean }> {
  if (!Number.isInteger(input.points) || input.points <= 0) throw new CrmError("Jumlah poin harus lebih dari 0.");
  const existing = await trx
    .selectFrom("crm_point_transactions")
    .select(["id", "points"])
    .where("merchant_id", "=", input.merchantId)
    .where("idempotency_key", "=", input.idempotencyKey)
    .executeTakeFirst();
  if (existing) return { transactionId: existing.id, taken: -existing.points, duplicate: true };

  const lots = await trx
    .selectFrom("crm_point_lots as l")
    .select(["l.id", "l.points_remaining", "l.earn_transaction_id"])
    .where("l.customer_id", "=", input.customerId)
    .where("l.points_remaining", ">", 0)
    .where("l.expires_at", ">", input.now)
    .orderBy(sql`(l.earn_transaction_id = ${input.preferLotTransactionId ?? null}::uuid) IS TRUE`, "desc")
    .orderBy("l.expires_at")
    .orderBy("l.created_at")
    .forUpdate()
    .execute();
  const available = lots.reduce((sum, lot) => sum + lot.points_remaining, 0);
  if (available < input.points && !input.allowPartial) {
    throw new CrmError(`Poin tidak cukup. Saldo ${available.toLocaleString("id-ID")} poin.`, "insufficient_points");
  }
  const taking = Math.min(available, input.points);
  // Only a reversal may be a 0-point row (migration 0074); anything else that finds nothing writes nothing.
  if (taking === 0 && input.kind !== "reverse") return { transactionId: null, taken: 0, duplicate: false };
  const shortfall = taking < input.points ? `${input.unit === "stempel" ? "Stempel" : "Poin"} kurang ${input.points - taking}; sudah dipakai sebelumnya.` : null;
  const note = [input.note, shortfall].filter(Boolean).join(" ") || null;

  const tx = await trx
    .insertInto("crm_point_transactions")
    .values({
      merchant_id: input.merchantId,
      customer_id: input.customerId,
      kind: input.kind,
      points: -taking,
      status: input.holdUntil ? "held" : "posted",
      hold_expires_at: input.holdUntil ?? null,
      crm_order_id: input.crmOrderId ?? null,
      reference: input.reference ?? null,
      idempotency_key: input.idempotencyKey,
      note,
      created_by: input.createdBy ?? null,
      created_at: input.now,
      posted_at: input.holdUntil ? null : input.now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  let left = taking;
  for (const lot of lots) {
    if (left === 0) break;
    const use = Math.min(left, lot.points_remaining);
    await trx.updateTable("crm_point_lots").set({ points_remaining: lot.points_remaining - use }).where("id", "=", lot.id).execute();
    await trx.insertInto("crm_point_lot_usages").values({ lot_id: lot.id, transaction_id: tx.id, points: use }).execute();
    left -= use;
  }
  await refreshBalance(trx, input.customerId);
  return { transactionId: tx.id, taken: taking, duplicate: false };
}

/**
 * Gives the points of a held redemption back to the lots they came from. A lot that expired while
 * the points were held does not get them back: that part is posted as an expire transaction against
 * the lot, the same way `expirePoints` records expiry, so the ledger still adds up.
 */
export async function releaseHeldTransaction(trx: CrmTx, transactionId: string, now: Date = new Date()): Promise<boolean> {
  const tx = await trx
    .selectFrom("crm_point_transactions")
    .select(["id", "merchant_id", "customer_id", "status"])
    .where("id", "=", transactionId)
    .forUpdate()
    .executeTakeFirst();
  if (!tx || tx.status !== "held") return false;
  const usages = await trx
    .selectFrom("crm_point_lot_usages as u")
    .innerJoin("crm_point_lots as l", "l.id", "u.lot_id")
    .select(["u.lot_id", "u.points", "l.expires_at"])
    .where("u.transaction_id", "=", tx.id)
    .execute();
  const expired = usages.filter((usage) => usage.expires_at <= now);
  for (const usage of usages) {
    if (usage.expires_at <= now) continue;
    await trx
      .updateTable("crm_point_lots")
      .set({ points_remaining: sql`points_remaining + ${usage.points}` })
      .where("id", "=", usage.lot_id)
      .execute();
  }
  await trx.deleteFrom("crm_point_lot_usages").where("transaction_id", "=", tx.id).execute();
  await trx
    .updateTable("crm_point_transactions")
    .set({ status: "released", hold_expires_at: null })
    .where("id", "=", tx.id)
    .execute();
  const expiredPoints = expired.reduce((sum, usage) => sum + usage.points, 0);
  if (expiredPoints > 0) {
    const expiry = await trx
      .insertInto("crm_point_transactions")
      .values({
        merchant_id: tx.merchant_id,
        customer_id: tx.customer_id,
        kind: "expire",
        points: -expiredPoints,
        status: "posted",
        idempotency_key: `expire:release:${tx.id}`,
        note: "Poin kedaluwarsa saat ditahan untuk pesanan yang tidak jadi dibayar.",
        created_at: now,
        posted_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const usage of expired) {
      await trx.insertInto("crm_point_lot_usages").values({ lot_id: usage.lot_id, transaction_id: expiry.id, points: usage.points }).execute();
    }
  }
  await refreshBalance(trx, tx.customer_id);
  return true;
}

export async function commitHeldTransaction(trx: CrmTx, transactionId: string, now: Date): Promise<boolean> {
  const result = await trx
    .updateTable("crm_point_transactions")
    .set({ status: "posted", hold_expires_at: null, posted_at: now })
    .where("id", "=", transactionId)
    .where("status", "=", "held")
    .executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

export interface RedemptionQuote {
  points: number;
  discount: number;
  maxPoints: number;
  balance: number;
}

/** How many points can pay for part of an order, and what they are worth. */
export function quoteRedemption(program: Program, balance: number, orderSubtotal: number, requested: number): RedemptionQuote {
  const maxByOrder = program.pointValue > 0 ? Math.floor((orderSubtotal * program.maxRedeemPercent) / 100 / program.pointValue) : 0;
  const maxPoints = Math.max(0, Math.min(balance, maxByOrder));
  const points = Math.max(0, Math.min(Math.floor(requested), maxPoints));
  return { points, discount: points * program.pointValue, maxPoints, balance };
}

/**
 * Holds points to pay part of an order at checkout. The hold becomes final when the order is paid
 * and is released when the payment expires or the order is cancelled. Holding again for the same
 * order replaces the earlier hold.
 */
export async function holdPointsForOrder(
  db: CrmConn,
  input: { merchantId: string; customerId: string; orderId: string; points: number; orderSubtotal: number; now?: Date },
): Promise<{ transactionId: string; points: number; discount: number }> {
  const now = input.now ?? new Date();
  return inTransaction(db, async (trx) => {
    const program = await ensureProgram(trx, input.merchantId);
    if (!program.isActive) throw new CrmError("Program poin sedang tidak aktif.", "program_inactive");
    // A stamp buys only the card's own reward (ADR-075).
    if (program.mode === "stamps") throw new CrmError("Program ini memakai kartu stempel.", "stamp_mode");
    await lockCustomer(trx, input.merchantId, input.customerId);
    if (program.redeemRequiresVerified && !(await isVerified(trx, input.merchantId, input.customerId))) {
      throw new CrmError("Verifikasi nomor HP dulu (kode WhatsApp atau QR Poin saya) untuk menukar poin.", "verification_required");
    }
    // A new hold for the same order replaces the old one.
    const previous = await trx
      .selectFrom("crm_point_transactions")
      .select("id")
      .where("merchant_id", "=", input.merchantId)
      .where("reference", "=", input.orderId)
      .where("kind", "=", "redeem")
      .where("status", "=", "held")
      .execute();
    for (const tx of previous) await releaseHeldTransaction(trx, tx.id, now);
    const committed = await trx
      .selectFrom("crm_point_transactions")
      .select("id")
      .where("merchant_id", "=", input.merchantId)
      .where("reference", "=", input.orderId)
      .where("kind", "=", "redeem")
      .where("status", "=", "posted")
      .executeTakeFirst();
    if (committed) throw new CrmError("Poin untuk pesanan ini sudah dipakai.", "already_redeemed");

    if (input.points < program.minRedeemPoints) {
      throw new CrmError(`Minimal ${program.minRedeemPoints.toLocaleString("id-ID")} poin untuk ditukar.`, "below_minimum");
    }
    const balanceRow = await trx
      .selectFrom("crm_customers")
      .select("points_balance")
      .where("id", "=", input.customerId)
      .executeTakeFirstOrThrow();
    const quote = quoteRedemption(program, toInt(balanceRow.points_balance), input.orderSubtotal, input.points);
    if (quote.points < input.points) {
      throw new CrmError(`Maksimal ${quote.maxPoints.toLocaleString("id-ID")} poin untuk pesanan ini.`, "above_maximum");
    }
    const attempt = previous.length;
    const debit = await debitPoints(trx, {
      merchantId: input.merchantId,
      customerId: input.customerId,
      kind: "redeem",
      points: quote.points,
      idempotencyKey: `redeem:${input.orderId}:${attempt}:${now.getTime()}`,
      holdUntil: new Date(now.getTime() + POINT_HOLD_MINUTES * 60_000),
      reference: input.orderId,
      now,
    });
    return { transactionId: debit.transactionId!, points: quote.points, discount: quote.discount };
  });
}

/** Commits or releases every point hold on one order. */
export async function settlePointHolds(trx: CrmTx, merchantId: string, orderId: string, outcome: "commit" | "release", now: Date, crmOrderId?: string) {
  const held = await trx
    .selectFrom("crm_point_transactions")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("reference", "=", orderId)
    .where("kind", "=", "redeem")
    .where("status", "=", "held")
    .execute();
  for (const tx of held) {
    if (outcome === "commit") {
      await commitHeldTransaction(trx, tx.id, now);
      if (crmOrderId) await trx.updateTable("crm_point_transactions").set({ crm_order_id: crmOrderId }).where("id", "=", tx.id).execute();
    } else {
      await releaseHeldTransaction(trx, tx.id, now);
    }
  }
  return held.length;
}

/** Days a customer keeps restored points that were close to expiring when they were spent. */
export const RESTORE_GRACE_DAYS = 30;

/**
 * Gives back points a cancelled or refunded order had paid with, as a new lot. The lot keeps the
 * latest expiry of the points that were spent, so cancelling an order is not a way to renew old
 * points, but it gets at least RESTORE_GRACE_DAYS since the cancellation is rarely the guest's doing.
 * Runs once per order.
 */
export async function restoreRedeemedPoints(trx: CrmTx, merchantId: string, orderId: string, program: Program, now: Date) {
  const redeemed = await trx
    .selectFrom("crm_point_transactions as t")
    .innerJoin("crm_point_lot_usages as u", "u.transaction_id", "t.id")
    .innerJoin("crm_point_lots as l", "l.id", "u.lot_id")
    .select(["t.customer_id", sql<string>`sum(u.points)`.as("points"), (eb) => eb.fn.max("l.expires_at").as("latest_expiry")])
    .where("t.merchant_id", "=", merchantId)
    .where("t.reference", "=", orderId)
    .where("t.kind", "=", "redeem")
    .where("t.status", "=", "posted")
    .groupBy("t.customer_id")
    .execute();
  const grace = new Date(now.getTime() + RESTORE_GRACE_DAYS * 86_400_000);
  for (const row of redeemed) {
    const points = toInt(row.points);
    if (points <= 0) continue;
    const latest = row.latest_expiry ? new Date(row.latest_expiry as unknown as string | Date) : addMonths(now, program.pointsExpiryMonths);
    await creditPoints(trx, {
      merchantId,
      customerId: row.customer_id,
      kind: "restore",
      points,
      idempotencyKey: `restore:${orderId}`,
      reference: orderId,
      note: "Poin dikembalikan karena pesanan dibatalkan atau di-refund.",
      now,
      expiresAt: latest > grace ? latest : grace,
    });
  }
}

/** Releases holds whose order was never paid in time. */
export async function releaseExpiredHolds(db: CrmConn, now: Date, limit = 200): Promise<number> {
  const due = await db
    .selectFrom("crm_point_transactions")
    .select("id")
    .where("status", "=", "held")
    .where("hold_expires_at", "<", now)
    .limit(limit)
    .execute();
  let released = 0;
  for (const tx of due) {
    if (await inTransaction(db, (trx) => releaseHeldTransaction(trx, tx.id, now))) released += 1;
  }
  return released;
}

/** Turns the remaining points of expired lots into one expire transaction per customer and day. */
export async function expirePoints(db: CrmConn, now: Date, limit = 500): Promise<number> {
  const due = await db
    .selectFrom("crm_point_lots")
    .select(["merchant_id", "customer_id"])
    .where("points_remaining", ">", 0)
    .where("expires_at", "<=", now)
    .groupBy(["merchant_id", "customer_id"])
    .limit(limit)
    .execute();
  let expired = 0;
  for (const group of due) {
    expired += await inTransaction(db, (trx) => expireCustomerLots(trx, group.merchant_id, group.customer_id, now));
  }
  return expired;
}

/**
 * Closes one customer's lots that are past their date with one `expire` entry, and refreshes the
 * balance. Used by the nightly job and by a programme mode switch (#405), which must leave 0.
 */
export async function expireCustomerLots(trx: CrmTx, merchantId: string, customerId: string, now: Date): Promise<number> {
  const lots = await trx
    .selectFrom("crm_point_lots")
    .select(["id", "points_remaining"])
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("points_remaining", ">", 0)
    .where("expires_at", "<=", now)
    .forUpdate()
    .execute();
  const total = lots.reduce((sum, lot) => sum + lot.points_remaining, 0);
  if (total === 0) return 0;
  const tx = await trx
    .insertInto("crm_point_transactions")
    .values({
      merchant_id: merchantId,
      customer_id: customerId,
      kind: "expire",
      points: -total,
      status: "posted",
      idempotency_key: `expire:${customerId}:${now.toISOString()}`,
      note: "Poin kedaluwarsa.",
      created_at: now,
      posted_at: now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const lot of lots) {
    await trx.updateTable("crm_point_lots").set({ points_remaining: 0 }).where("id", "=", lot.id).execute();
    await trx.insertInto("crm_point_lot_usages").values({ lot_id: lot.id, transaction_id: tx.id, points: lot.points_remaining }).execute();
  }
  await refreshBalance(trx, customerId);
  return total;
}

/** A staff correction. Needs a reason; taking more than the balance is refused. */
export async function adjustPoints(
  db: CrmConn,
  input: { merchantId: string; customerId: string; points: number; note: string; membershipId: string; now?: Date },
): Promise<void> {
  const now = input.now ?? new Date();
  const note = input.note.trim();
  if (!note || note.length > 200) throw new CrmError("Tulis alasan penyesuaian (maksimal 200 karakter).");
  if (!Number.isInteger(input.points) || input.points === 0 || Math.abs(input.points) > 1_000_000) {
    throw new CrmError("Jumlah poin harus angka bulat, bukan 0, dan maksimal 1.000.000.");
  }
  await inTransaction(db, async (trx) => {
    const program = await ensureProgram(trx, input.merchantId);
    await lockCustomer(trx, input.merchantId, input.customerId);
    const key = `adjust:${input.customerId}:${now.getTime()}:${input.points}`;
    if (input.points > 0) {
      await creditPoints(trx, {
        merchantId: input.merchantId,
        customerId: input.customerId,
        kind: "adjust",
        points: input.points,
        idempotencyKey: key,
        note,
        createdBy: input.membershipId,
        now,
        expiresAt: addMonths(now, program.pointsExpiryMonths),
      });
    } else {
      await debitPoints(trx, {
        merchantId: input.merchantId,
        customerId: input.customerId,
        kind: "adjust",
        points: -input.points,
        idempotencyKey: key,
        note,
        createdBy: input.membershipId,
        now,
      });
    }
  });
}

export interface LedgerEntry {
  id: string;
  kind: string;
  points: number;
  status: string;
  note: string | null;
  orderNo: string | null;
  createdAt: Date;
  expiresAt: Date | null;
}

export async function listLedger(db: CrmConn, merchantId: string, customerId: string, limit = 50): Promise<LedgerEntry[]> {
  const rows = await db
    .selectFrom("crm_point_transactions as t")
    .leftJoin("crm_orders as o", "o.id", "t.crm_order_id")
    .leftJoin("crm_point_lots as l", "l.earn_transaction_id", "t.id")
    .select(["t.id", "t.kind", "t.points", "t.status", "t.note", "t.created_at", "o.order_no", "l.expires_at"])
    .where("t.merchant_id", "=", merchantId)
    .where("t.customer_id", "=", customerId)
    .where("t.status", "<>", "released")
    .orderBy("t.created_at", "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    points: row.points,
    status: row.status,
    note: row.note,
    orderNo: row.order_no,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }));
}

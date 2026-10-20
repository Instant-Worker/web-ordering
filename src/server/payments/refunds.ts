import "server-only";
import type { Kysely } from "kysely";
import { hasPermission } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { accessibleStoreIds } from "@/server/stores/access";
import { PaymentConfigError } from "./methods";

/*
 * Refunds waiting for staff (ADR-034). A gateway payment that settled for more than its order could
 * take gets a pending `refunds` row (online.ts), and so does a QRIS or EDC payment when Counter voids
 * or cancels after payment (#158; cash goes back from the drawer at once). Servana does not call a
 * refund API, except the one automatic attempt for a late payment on an order its own payment ended
 * (ADR-074, auto-refund.ts; a row it could not refund stays here): staff return the money in the
 * gateway's dashboard or on the EDC terminal, then mark the
 * row done here, which records when and by whom (the settings audit log) and, optionally, the refund
 * reference.
 */

/** Staff acting on refunds, with their permissions: refunds need `payment.config`. */
export interface RefundActor extends Actor {
  permissions: ReadonlySet<string>;
}

export interface PendingRefund {
  id: string;
  orderId: string;
  orderNo: string;
  storeId: string;
  storeName: string;
  /** The store's time zone, to show `createdAt` in local time. */
  timezone: string;
  amount: number;
  reason: string;
  createdAt: Date;
  /** The gateway's order id for the payment (Midtrans `order_id`), to find it in the dashboard. */
  paymentRef: string | null;
  /** The gateway's transaction id, when it settled. */
  transactionId: string | null;
  /** How the guest paid ("QRIS", "Kartu debit (EDC)"), and whether it went through the gateway. */
  method: string;
  viaGateway: boolean;
  /** The EDC approval code of a card payment taken at Counter, to find it on the terminal. */
  referenceNo: string | null;
}

function requireRefundPermission(actor: RefundActor) {
  if (!hasPermission(actor, "payment.config")) {
    throw new PaymentConfigError("Akun Anda tidak punya izin mengurus refund pembayaran.");
  }
}

/**
 * The pending refunds of the merchant's stores in `stores` (null: every store), joined as the Studio
 * list shows them. The list and the "Hari ini" badge read the same rows; the list shows the oldest 200
 * of them, while the badge counts them all.
 */
function pendingRefunds(db: Kysely<DB>, merchantId: string, stores: ReadonlySet<string> | null) {
  let query = db
    .selectFrom("refunds as r")
    .innerJoin("orders as o", "o.id", "r.order_id")
    // The payment was for the order itself, or for the table bill it is on (a void or cancel at Counter, #158).
    .innerJoin("payments as p", (join) =>
      join.onRef("p.id", "=", "r.payment_id").on((eb) => eb.or([eb("p.order_id", "=", eb.ref("o.id")), eb("p.table_session_id", "=", eb.ref("o.table_session_id"))])),
    )
    .innerJoin("merchant_payment_methods as mpm", "mpm.id", "p.merchant_payment_method_id")
    .innerJoin("payment_methods as pm", "pm.code", "mpm.payment_method_code")
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "o.store_id").onRef("s.merchant_id", "=", "o.merchant_id"))
    .where("o.merchant_id", "=", merchantId)
    .where("r.status", "=", "pending");
  if (stores) query = query.where("o.store_id", "in", [...stores]);
  return query;
}

/**
 * How many refunds wait in the stores the actor manages, for Studio's "Hari ini" badge (#366): the full
 * total, not capped at the 200 rows listPendingRefunds shows, so a backlog is never under-reported. Zero for
 * staff without `payment.config`, who cannot open the list, rather than an error: the badge is on every page.
 */
export async function countPendingRefunds(db: Kysely<DB>, actor: RefundActor): Promise<number> {
  if (!hasPermission(actor, "payment.config")) return 0;
  const stores = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (stores && stores.size === 0) return 0;
  const row = await pendingRefunds(db, actor.merchantId, stores)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/** Pending refunds of the merchant's stores the actor manages, oldest first. */
export async function listPendingRefunds(db: Kysely<DB>, actor: RefundActor): Promise<PendingRefund[]> {
  requireRefundPermission(actor);
  const stores = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (stores && stores.size === 0) return [];
  const query = pendingRefunds(db, actor.merchantId, stores).select([
    "r.id",
    "r.amount",
    "r.reason",
    "r.created_at",
    "o.id as order_id",
    "o.order_no",
    "o.store_id",
    "s.name as store_name",
    "s.timezone",
    "p.provider_ref",
    "p.provider_transaction_id",
    "p.integration_id",
    "p.reference_no",
    "pm.display_name as method",
  ]);
  const rows = await query.orderBy("r.created_at").orderBy("r.id").limit(200).execute();
  return rows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    orderNo: row.order_no,
    storeId: row.store_id,
    storeName: row.store_name,
    timezone: row.timezone,
    amount: Number(row.amount),
    reason: row.reason,
    createdAt: row.created_at,
    paymentRef: row.provider_ref,
    transactionId: row.provider_transaction_id,
    method: row.method,
    viaGateway: row.integration_id !== null,
    referenceNo: row.reference_no,
  }));
}

export interface MarkRefundedInput {
  refundId: string;
  storeId: string;
  /** The gateway's refund reference, when staff have one. */
  providerRef: string;
}

/**
 * Records that staff returned a pending refund's money in the gateway's dashboard: the row becomes
 * `succeeded` with `completed_at`, and the audit log keeps who did it. Reports and CRM count it from then.
 */
export async function markRefunded(db: Kysely<DB>, actor: RefundActor, input: MarkRefundedInput, now: Date = new Date()): Promise<void> {
  requireRefundPermission(actor);
  if (!isUuid(input.refundId) || !isUuid(input.storeId)) throw new PaymentConfigError("Refund tidak ditemukan.");
  const providerRef = input.providerRef.trim();
  if (providerRef.length > 100) throw new PaymentConfigError("Nomor refund terlalu panjang (maksimal 100 karakter).");
  const stores = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (stores && !stores.has(input.storeId)) throw new PaymentConfigError("Refund tidak ditemukan.");

  await db.transaction().execute(async (trx) => {
    const refund = await trx
      .selectFrom("refunds as r")
      .innerJoin("orders as o", "o.id", "r.order_id")
      .select(["r.id", "r.status", "r.amount", "r.provider_ref", "r.payment_id", "o.order_no"])
      .where("r.id", "=", input.refundId)
      .where("o.merchant_id", "=", actor.merchantId)
      .where("o.store_id", "=", input.storeId)
      .forUpdate("r")
      .executeTakeFirst();
    if (!refund) throw new PaymentConfigError("Refund tidak ditemukan.");
    if (refund.status !== "pending") throw new PaymentConfigError("Refund ini sudah ditandai sebelumnya.");
    await trx
      .updateTable("refunds")
      .set({ status: "succeeded", completed_at: now, ...(providerRef ? { provider_ref: providerRef } : {}) })
      .where("id", "=", refund.id)
      .where("status", "=", "pending")
      .execute();
    await audit(
      trx,
      actor,
      "refunds",
      refund.id,
      { status: "pending", provider_ref: refund.provider_ref },
      { status: "succeeded", provider_ref: providerRef || refund.provider_ref, completed_at: now.toISOString(), order_no: refund.order_no, amount: Number(refund.amount) },
    );
  });
}

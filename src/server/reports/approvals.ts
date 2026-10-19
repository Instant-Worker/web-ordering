import { sql, type Kysely } from "kysely";
import { hasPermission } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { isUuid } from "@/server/menu/validation";
import { storesFor, type ReportScope } from "./scope";

/*
 * The manager approval log (#299, ADR-057). Every PIN a manager gave at Counter is a `manager_approvals`
 * row; Studio shows them read-only on the order and on the cashier's shift, so an owner can ask why a
 * discount was approved and see whether one manager approves too often. Nothing here writes: the rows
 * are the record. Every query is scoped to the merchant and the viewer's stores.
 */

/**
 * Who sees the log (#299): the owner (`staff.manage`, which a brand admin also holds; assumption), and a
 * manager of that store, meaning someone who may approve there: `order.void` or `order.discount` with
 * the store in their reach. A cashier holds neither, so a cashier given `report.read` still does not see
 * it. The pages also require `report.read`.
 */
export function canSeeApprovals(
  access: { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> },
  scope: { storeIds: readonly string[] | null },
  storeId: string,
): boolean {
  if (hasPermission(access, "staff.manage")) return true;
  if (!hasPermission(access, "order.void") && !hasPermission(access, "order.discount")) return false;
  return scope.storeIds === null || scope.storeIds.includes(storeId);
}

export interface RefundPart {
  amount: number;
  methods: string[];
}

export type ApprovalKind = "discount" | "void" | "cancel";

export interface ApprovalEntry {
  id: string;
  /** When it was asked for: the time the shift window filters on too (review of #306). */
  at: Date;
  used: boolean;
  action: ApprovalKind;
  /** "Diskon", "Batalkan item", "Batalkan pesanan", with "· kembalikan uang" when money went back. */
  label: string;
  /** Discount: the rupiah, and its share of the subtotal when it was asked. */
  amount: number | null;
  percent: number | null;
  /** Void: the lines named, "2× Nasi Goreng". */
  lines: string[];
  /**
   * Money given back with this approval, and how, split by whether it has left yet (review of #306):
   * `succeeded` was paid out (cash from the drawer, or marked done in Studio); `pending` still waits in
   * Studio "Refund menunggu" (EDC, QRIS). Null when nothing went back.
   */
  refund: RefundPart & { pending: RefundPart } | null;
  reason: string;
  cashier: string;
  manager: string;
  managerId: string;
  /** Null for a new order's discount approval that was never spent: the order was not sent (#281). */
  orderId: string | null;
  orderNo: string | null;
}

const ACTION_LABEL: Record<ApprovalKind, string> = { discount: "Diskon", void: "Batalkan item", cancel: "Batalkan pesanan" };

interface Payload {
  match?: { lines?: { itemId: string; qty: number | null }[]; percent?: string; amount?: number | null };
  amount?: number;
  percentOfSubtotal?: number | null;
}

async function readApprovals(
  db: Kysely<DB>,
  scope: ReportScope,
  filter: { orderId: string } | { deviceId: string | null; cashierId: string; storeId: string; from: Date; to: Date | null },
): Promise<ApprovalEntry[]> {
  const stores = storesFor(scope, null);
  if (stores && stores.length === 0) return [];
  let query = db
    .selectFrom("manager_approvals as a")
    // Left: a discount approved for a new order the cashier then never sent has no order (#281).
    .leftJoin("orders as o", (join) => join.onRef("o.id", "=", "a.order_id").onRef("o.merchant_id", "=", "a.merchant_id"))
    .innerJoin("memberships as rm", (join) => join.onRef("rm.id", "=", "a.requested_by").onRef("rm.merchant_id", "=", "a.merchant_id"))
    .innerJoin("users as ru", "ru.id", "rm.user_id")
    .innerJoin("memberships as am", (join) => join.onRef("am.id", "=", "a.approved_by").onRef("am.merchant_id", "=", "a.merchant_id"))
    .innerJoin("users as au", "au.id", "am.user_id")
    .select([
      "a.id",
      "a.action",
      "a.payload",
      "a.reason",
      "a.created_at",
      "a.used_at",
      "a.order_id",
      "a.approved_by",
      "o.order_no",
      "ru.full_name as cashier",
      "au.full_name as manager",
      // One read of the approval's refunds per row, with each one's status (refunds_approval, 0068).
      sql<{ status: string; amount: number; method: string }[] | null>`(SELECT json_agg(json_build_object('status', r.status, 'amount', r.amount, 'method', pm.display_name) ORDER BY pm.display_name)
          FROM refunds r
          JOIN payments p ON p.id = r.payment_id
          JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
          JOIN payment_methods pm ON pm.code = mpm.payment_method_code
         WHERE r.approval_id = a.id AND r.status <> 'failed')`.as("refunds"),
    ])
    .where("a.merchant_id", "=", scope.merchantId);
  if (stores) query = query.where("a.store_id", "in", [...stores]);
  if ("orderId" in filter) query = query.where("a.order_id", "=", filter.orderId);
  else {
    // The shift's till while it was open; a shift without a recorded device falls back to its cashier.
    query = query.where("a.store_id", "=", filter.storeId).where("a.created_at", ">=", filter.from);
    query = filter.deviceId ? query.where("a.device_id", "=", filter.deviceId) : query.where("a.requested_by", "=", filter.cashierId);
    if (filter.to) query = query.where("a.created_at", "<=", filter.to);
  }
  const rows = await query.orderBy("a.created_at").orderBy("a.id").execute();

  // The names of the lines a void approval named, from the orders they belong to.
  const itemIds = [...new Set(rows.flatMap((row) => ((row.payload as Payload | null)?.match?.lines ?? []).map((line) => line.itemId)))].filter(isUuid);
  const names = itemIds.length
    ? new Map(
        (
          await db
            .selectFrom("order_items as oi")
            .innerJoin("orders as o", "o.id", "oi.order_id")
            .select(["oi.id", "oi.name_snapshot", "oi.qty"])
            .where("oi.id", "in", itemIds)
            .where("o.merchant_id", "=", scope.merchantId)
            // The viewer's stores too, as every other read here (review of #306).
            .$if(stores !== null, (q) => q.where("o.store_id", "in", [...(stores ?? [])]))
            .execute()
        ).map((item) => [item.id, item]),
      )
    : new Map<string, { name_snapshot: string; qty: number }>();

  return rows.map((row) => {
    const payload = (row.payload ?? {}) as Payload;
    const action = (row.action in ACTION_LABEL ? row.action : "void") as ApprovalKind;
    const refund = refundParts(row.refunds ?? []);
    const lines = (payload.match?.lines ?? []).map((line) => {
      const item = names.get(line.itemId);
      return `${line.qty ?? item?.qty ?? 1}× ${item?.name_snapshot ?? "item"}`;
    });
    return {
      id: row.id,
      at: new Date(row.created_at),
      used: row.used_at !== null,
      action,
      // "kembalikan uang" only once all of it went back; while any part waits, the label says so.
      label: !refund ? ACTION_LABEL[action] : refund.pending.amount > 0 ? `${ACTION_LABEL[action]} · pengembalian menunggu` : `${ACTION_LABEL[action]} · kembalikan uang`,
      amount: action === "discount" ? (payload.amount ?? payload.match?.amount ?? null) : null,
      // The share of the subtotal recorded when it was asked; the asked percent for an older row without it.
      percent: action === "discount" ? (payload.percentOfSubtotal ?? (payload.match?.percent !== undefined ? Number(payload.match.percent) : null)) : null,
      lines,
      refund,
      reason: row.reason,
      cashier: row.cashier,
      manager: row.manager,
      managerId: row.approved_by,
      orderId: row.order_id,
      orderNo: row.order_no,
    };
  });
}

/** An approval's refunds, paid out and still waiting, each with its methods. */
export function refundParts(rows: readonly { status: string; amount: number | string; method: string }[]): ApprovalEntry["refund"] {
  const part = (status: (s: string) => boolean): RefundPart => {
    const mine = rows.filter((r) => status(r.status));
    return { amount: mine.reduce((sum, r) => sum + Number(r.amount), 0), methods: [...new Set(mine.map((r) => r.method))] };
  };
  const done = part((s) => s === "succeeded");
  const pending = part((s) => s === "pending");
  return done.amount + pending.amount > 0 ? { ...done, pending } : null;
}

/** The approvals given for one order, oldest first. */
export async function listOrderApprovals(db: Kysely<DB>, scope: ReportScope, orderId: string): Promise<ApprovalEntry[]> {
  if (!isUuid(orderId)) return [];
  return readApprovals(db, scope, { orderId });
}

/**
 * The approvals asked for on the shift's device while it was open, and how many each manager gave,
 * most first: the summary above the list.
 */
export async function listShiftApprovals(
  db: Kysely<DB>,
  scope: ReportScope,
  shift: { deviceId: string | null; cashierId: string; storeId: string; openedAt: Date; closedAt: Date | null },
): Promise<{ entries: ApprovalEntry[]; byManager: { managerId: string; name: string; count: number }[] }> {
  const entries = await readApprovals(db, scope, {
    deviceId: shift.deviceId,
    cashierId: shift.cashierId,
    storeId: shift.storeId,
    from: shift.openedAt,
    to: shift.closedAt,
  });
  const counts = new Map<string, { managerId: string; name: string; count: number }>();
  for (const entry of entries) {
    const row = counts.get(entry.managerId) ?? { managerId: entry.managerId, name: entry.manager, count: 0 };
    row.count += 1;
    counts.set(entry.managerId, row);
  }
  return { entries, byManager: [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "id")) };
}

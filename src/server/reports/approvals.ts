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

export type ApprovalKind = "discount" | "void" | "cancel";

export interface ApprovalEntry {
  id: string;
  /** When it was used, or asked for when it never was. */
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
  /** Money given back with this approval, and how. */
  refund: { amount: number; methods: string[] } | null;
  reason: string;
  cashier: string;
  manager: string;
  managerId: string;
  orderId: string;
  orderNo: string;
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
    .innerJoin("orders as o", (join) => join.onRef("o.id", "=", "a.order_id").onRef("o.merchant_id", "=", "a.merchant_id"))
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
      sql<string>`coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.approval_id = a.id AND r.status <> 'failed'), 0)`.as("refund"),
      sql<string[] | null>`(SELECT array_agg(DISTINCT pm.display_name ORDER BY pm.display_name) FROM refunds r
          JOIN payments p ON p.id = r.payment_id
          JOIN merchant_payment_methods mpm ON mpm.id = p.merchant_payment_method_id
          JOIN payment_methods pm ON pm.code = mpm.payment_method_code
         WHERE r.approval_id = a.id AND r.status <> 'failed')`.as("refund_methods"),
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
            .execute()
        ).map((item) => [item.id, item]),
      )
    : new Map<string, { name_snapshot: string; qty: number }>();

  return rows.map((row) => {
    const payload = (row.payload ?? {}) as Payload;
    const action = (row.action in ACTION_LABEL ? row.action : "void") as ApprovalKind;
    const refund = Number(row.refund);
    const lines = (payload.match?.lines ?? []).map((line) => {
      const item = names.get(line.itemId);
      return `${line.qty ?? item?.qty ?? 1}× ${item?.name_snapshot ?? "item"}`;
    });
    return {
      id: row.id,
      at: new Date(row.used_at ?? row.created_at),
      used: row.used_at !== null,
      action,
      label: refund > 0 ? `${ACTION_LABEL[action]} · kembalikan uang` : ACTION_LABEL[action],
      amount: action === "discount" ? (payload.amount ?? payload.match?.amount ?? null) : null,
      // The share of the subtotal recorded when it was asked; the asked percent for an older row without it.
      percent: action === "discount" ? (payload.percentOfSubtotal ?? (payload.match?.percent !== undefined ? Number(payload.match.percent) : null)) : null,
      lines,
      refund: refund > 0 ? { amount: refund, methods: row.refund_methods ?? [] } : null,
      reason: row.reason,
      cashier: row.cashier,
      manager: row.manager,
      managerId: row.approved_by,
      orderId: row.order_id,
      orderNo: row.order_no,
    };
  });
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

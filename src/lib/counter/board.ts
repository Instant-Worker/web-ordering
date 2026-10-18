/*
 * Counter's order board (#157, design or-1): open orders in three columns, Baru / Dibuat / Siap diambil,
 * each card with one next step. The steps move the order's items through the kitchen statuses
 * (ADR-014); the order's own status follows on the server. Payment is never decided here: "Terima bayar"
 * only opens the payment sheet.
 */

export type BoardColumn = "new" | "cooking" | "ready";

export interface BoardOrder {
  status: string;
  paymentStatus: string;
  channel: string;
  tableSessionId: string | null;
  grandTotal: number;
  /** A test order from Studio's "Coba" (ADR-058): never paid, only deleted. */
  isTest?: boolean;
}

export type BoardAction =
  | { kind: "pay"; label: string }
  | { kind: "kitchen"; status: "preparing" | "ready" | "served"; label: string }
  | { kind: "none"; label: string };

/** Unpaid and paid here, not on a table bill and not online: the cashier takes the money first. A test order is never paid. */
export function needsPayment(order: BoardOrder): boolean {
  return !order.isTest && !order.tableSessionId && (order.paymentStatus === "pay_at_counter" || order.paymentStatus === "unpaid") && order.grandTotal > 0;
}

/** The column of an open order. Without the cooking column, an order being cooked waits in Baru. */
export function boardColumn(order: BoardOrder, cooking: boolean): BoardColumn {
  if (order.status === "ready") return "ready";
  if (order.status === "preparing" && cooking) return "cooking";
  return "new";
}

/** The one button on a card. */
export function boardAction(order: BoardOrder, cooking: boolean): BoardAction {
  if (order.status === "pending_payment") return { kind: "none", label: "Menunggu bayar online" };
  if (needsPayment(order)) return { kind: "pay", label: "Terima bayar" };
  const column = boardColumn(order, cooking);
  if (column === "ready") return { kind: "kitchen", status: "served", label: order.channel === "takeaway" ? "Sudah diambil" : "Sudah diantar" };
  if (column === "new" && cooking) return { kind: "kitchen", status: "preparing", label: "Mulai buat" };
  return { kind: "kitchen", status: "ready", label: "Siap" };
}

/** Whole minutes an order has waited, for the card ("baru saja", "6 mnt"). */
export function waitedMinutes(placedAt: string | null, now: number): number {
  if (!placedAt) return 0;
  return Math.max(0, Math.floor((now - new Date(placedAt).getTime()) / 60_000));
}

/**
 * When a card gets the late edge. The store has no target time setting yet, so this is a fixed
 * assumption (15 minutes) until Studio has one.
 */
export const LATE_AFTER_MIN = 15;

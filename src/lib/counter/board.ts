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
  /** The server's answer to "nothing to pay" (lib/ordering/nothing-due.ts, #534): no "Terima bayar" then. Absent from older servers. */
  nothingDue?: boolean;
  /** A test order from Studio's "Coba" (ADR-058): never paid, only deleted. */
  isTest?: boolean;
}

export type BoardAction =
  | { kind: "pay"; label: string }
  | { kind: "kitchen"; status: "preparing" | "ready" | "served"; label: string }
  | { kind: "none"; label: string };

/**
 * Unpaid and paid here, not on a table bill and not online: the cashier takes the money first. A test
 * order is never paid, and an order the server says owes nothing has nothing to take.
 */
export function needsPayment(order: BoardOrder): boolean {
  return !order.isTest && !order.tableSessionId && (order.paymentStatus === "pay_at_counter" || order.paymentStatus === "unpaid") && order.nothingDue !== true && order.grandTotal > 0;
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

/*
 * Order numbers restart each business day, so yesterday's unserved A001 and today's A001 can share
 * the board (QA round 1b, #227). A card from an earlier business day names its day; the toast and the
 * buttons' accessible names name the order the same way. Display only: nothing here closes an order.
 */

const DAY_MS = 86_400_000;

/**
 * The day of an order from an earlier business day: "Kemarin", or the date ("16 Okt", with the year
 * when it differs). Null for today's order, or when either date is missing or malformed.
 */
export function earlierDay(businessDate: string | null | undefined, today: string | null | undefined): string | null {
  const day = Date.parse(`${businessDate}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(day) || !Number.isFinite(now) || day >= now) return null;
  if (now - day === DAY_MS) return "Kemarin";
  const sameYear = businessDate!.slice(0, 4) === today!.slice(0, 4);
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: sameYear ? undefined : "numeric", timeZone: "UTC" }).format(day);
}

/** The order named in a sentence: "A001", "A001 kemarin" or "A001 tanggal 16 Okt". */
export function orderRef(orderNo: string, day: string | null): string {
  if (!day) return orderNo;
  return day === "Kemarin" ? `${orderNo} kemarin` : `${orderNo} tanggal ${day}`;
}

/** The accessible name of a card's button: "Mulai buat pesanan A001", "Siap pesanan A001 kemarin". */
export function actionName(label: string, orderNo: string, day: string | null): string {
  return `${label} pesanan ${orderRef(orderNo, day)}`;
}

import type { ApprovalEntry } from "@/server/reports/approvals";
import { formatIdr } from "../crm/_ui/format";

/**
 * What an approval let through, for the "Nominal" column: the discount in rupiah and its share of the
 * subtotal, the lines a void named, and the money given back with its method (#299).
 */
export function approvalAmount(entry: Pick<ApprovalEntry, "action" | "amount" | "percent" | "lines" | "refund">): string {
  const parts: string[] = [];
  if (entry.action === "discount" && entry.amount !== null) {
    parts.push(entry.percent !== null ? `${formatIdr(entry.amount)} (${String(entry.percent).replace(".", ",")}%)` : formatIdr(entry.amount));
  } else if (entry.action === "discount" && entry.percent !== null) {
    parts.push(`${String(entry.percent).replace(".", ",")}%`);
  }
  if (entry.action === "void" && entry.lines.length) parts.push(entry.lines.join(", "));
  // Paid out and still waiting are worded apart, and both show when one approval has both (review of #306).
  const methods = (names: string[]) => (names.length ? ` · ${names.join(", ")}` : "");
  if (entry.refund && entry.refund.amount > 0) parts.push(`dikembalikan ${formatIdr(entry.refund.amount)}${methods(entry.refund.methods)}`);
  if (entry.refund && entry.refund.pending.amount > 0) {
    parts.push(`menunggu dikembalikan ${formatIdr(entry.refund.pending.amount)}${methods(entry.refund.pending.methods)}`);
  }
  return parts.join("; ") || "-";
}

/**
 * A refund row in the order's totals, worded as the approval log words it (review of #306): a refund
 * still waiting in Studio is not money back yet, so it is not subtracted with a minus.
 */
export function refundRow(refund: { status: string; amount: number; methodName: string }): { label: string; amount: string } {
  return refund.status === "pending"
    ? { label: `Menunggu dikembalikan · ${refund.methodName}`, amount: formatIdr(refund.amount) }
    : { label: `Uang dikembalikan · ${refund.methodName}`, amount: `−${formatIdr(refund.amount)}` };
}

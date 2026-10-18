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
  if (entry.refund) parts.push(`dikembalikan ${formatIdr(entry.refund.amount)}${entry.refund.methods.length ? ` · ${entry.refund.methods.join(", ")}` : ""}`);
  return parts.join("; ") || "-";
}

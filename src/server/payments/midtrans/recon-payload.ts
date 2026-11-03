import { parseRupiah } from "@/lib/recon/money";
import type { NotificationFacts } from "@/lib/recon/level1";

/*
 * The three fields reconciliation reads from a stored Midtrans notification (webhook_events.payload, already
 * redacted). The Midtrans payload shape stays in this folder; the matching in src/lib/recon knows no provider.
 * ASSUMPTION (Midtrans public docs): `gross_amount` is a decimal string such as "45000.00".
 */
export function readNotificationFacts(value: unknown): NotificationFacts | null {
  if (typeof value !== "object" || value === null) return null;
  const { s, f, g } = value as { s?: unknown; f?: unknown; g?: unknown };
  if (typeof s !== "string" || s.length === 0 || s.length > 40) return null;
  return {
    status: s,
    fraud: typeof f === "string" && f.length <= 40 ? f : null,
    gross: typeof g === "string" ? parseRupiah(g, { thousands: null, decimal: "." }) : null,
  };
}

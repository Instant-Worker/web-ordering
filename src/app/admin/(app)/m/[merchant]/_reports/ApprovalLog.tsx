import Link from "next/link";
import type { ApprovalEntry } from "@/server/reports/approvals";
import { approvalAmount } from "./approval-amount";

/**
 * The manager approvals, read-only: one row per PIN a manager gave. `orderHref` adds the order column
 * (the shift page); the order page leaves it out. On a phone the reason and names fold under the row.
 */
export function ApprovalLog({
  entries,
  timezone,
  orderHref,
}: {
  entries: readonly ApprovalEntry[];
  timezone: string;
  orderHref?: (orderId: string) => string;
}) {
  if (entries.length === 0) return <p className="admin-muted">Tidak ada persetujuan manajer.</p>;
  const time = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: timezone });
  return (
    <table className="crm-table">
      <thead>
        <tr>
          <th scope="col">Waktu</th>
          {orderHref && <th scope="col">Order</th>}
          <th scope="col">Tindakan</th>
          <th scope="col">Nominal</th>
          <th scope="col" className="crm-hide-sm">
            Alasan
          </th>
          <th scope="col" className="crm-hide-sm">
            Kasir
          </th>
          <th scope="col" className="crm-hide-sm">
            Manajer
          </th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.id}>
            <td>{time.format(entry.at)}</td>
            {orderHref && (
              <td>
                {/* A discount approved for a new order that was never sent has no order to open (#281). */}
                {entry.orderId ? <Link href={orderHref(entry.orderId)}>{entry.orderNo}</Link> : <span className="admin-muted">Pesanan baru</span>}
              </td>
            )}
            <td>
              <span className="reports-order">
                <span>
                  {entry.label}
                  {!entry.used && <small> · tidak dipakai</small>}
                </span>
                <small className="anomaly-show-sm">
                  {entry.reason} · diminta {entry.cashier} · disetujui {entry.manager}
                </small>
              </span>
            </td>
            <td>{approvalAmount(entry)}</td>
            <td className="crm-hide-sm">{entry.reason}</td>
            <td className="crm-hide-sm">{entry.cashier}</td>
            <td className="crm-hide-sm">{entry.manager}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "Budi 3 · Sari 1": how many approvals each manager gave on the shift, most first. */
export function ApprovalCounts({ byManager }: { byManager: readonly { managerId: string; name: string; count: number }[] }) {
  if (byManager.length === 0) return null;
  return (
    <ul className="reports-badges" aria-label="Jumlah persetujuan per manajer">
      {byManager.map((m) => (
        <li key={m.managerId} className="crm-status" data-tone="accent">
          {m.name}: {m.count}
        </li>
      ))}
    </ul>
  );
}

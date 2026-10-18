import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { DaySales } from "@/server/reports/performance";
import { formatIdr, formatNumber } from "../crm/_ui/format";

/** Ringkasan's "Penjualan hari ini": today's figures so far, one tap from the sales report for today (#188). */
export function TodayCard({ slug, today }: { slug: string; today: DaySales }) {
  const href = `/admin/m/${slug}/sales?${new URLSearchParams({ from: today.date, to: today.date })}`;
  return (
    <Link href={href} className="crm-card home-today crm-rise">
      <span className="home-today-text">
        <span className="home-today-label">Penjualan hari ini</span>
        <strong>{formatIdr(today.net)}</strong>
        <span className="admin-muted">
          {today.orders ? `${formatNumber(today.orders)} pesanan sejauh ini` : "Belum ada pesanan yang dihitung hari ini"}
        </span>
      </span>
      <span className="home-today-go">
        Lihat laporan
        <ChevronRight size={18} aria-hidden="true" />
      </span>
    </Link>
  );
}

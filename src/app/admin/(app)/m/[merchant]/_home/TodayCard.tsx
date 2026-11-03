import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { DaySales } from "@/server/reports/performance";
import { todayOrdersText } from "@/lib/reports/labels";
import { formatIdr, formatNumber } from "../crm/_ui/format";

/** Ringkasan's "Penjualan hari ini": today's figures so far, one tap from the sales report for today (#188). */
export function TodayCard({ slug, today }: { slug: string; today: DaySales }) {
  // Branches on different business dates have no single date to open; the report then opens on its default range (#262).
  const href = `/admin/m/${slug}/sales${today.datesDiffer ? "" : `?${new URLSearchParams({ from: today.date, to: today.date })}`}`;
  const compedHref = today.compedOrders > 0 ? `/admin/m/${slug}/sales/comped?from=${today.date}&to=${today.date}` : null;
  return (
    <Link href={href} className="crm-card home-today crm-rise">
      <span className="home-today-text">
        <span className="home-today-label">Penjualan hari ini</span>
        <strong>{formatIdr(today.net)}</strong>
        <span className="admin-muted">
          {todayOrdersText(today)}
          {today.datesDiffer ? " · semua cabang, tiap cabang menurut tanggal usahanya; laporan dibuka 7 hari terakhir" : ""}
        </span>
      </span>
      <span className="home-today-go">
        Lihat laporan
        <ChevronRight size={18} aria-hidden="true" />
      </span>
      {compedHref && today.compedOrders > 0 && (
        <a href={compedHref} className="home-today-comped">
          Digratiskan: {formatNumber(today.compedOrders)} pesanan · nilai menu {formatIdr(today.compedMenuValue)}
        </a>
      )}
    </Link>
  );
}

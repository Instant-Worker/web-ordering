import Link from "next/link";
import { REPORT_EXPORT_LIMIT, exportIsCapped } from "@/server/crm/member-report";
import { formatNumber } from "./format";

/** Member and points reports, as two pages under one CRM tab. */
export function ReportSwitch({ base, current }: { base: string; current: "members" | "points" }) {
  return (
    <nav className="crm-report-switch" aria-label="Jenis laporan">
      <Link href={`${base}/reports`} aria-current={current === "members" ? "page" : undefined}>
        Member
      </Link>
      <Link href={`${base}/reports/points`} aria-current={current === "points" ? "page" : undefined}>
        Poin
      </Link>
    </nav>
  );
}

/** "Halaman 2 dari 9" with previous and next links; nothing when everything fits on one page. */
export function ReportPager({ page, total, pageSize, link }: { page: number; total: number; pageSize: number; link: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav className="crm-pager" aria-label="Halaman">
      {page > 1 ? <Link href={link(page - 1)}>← Sebelumnya</Link> : <span />}
      <span className="admin-muted">
        Halaman {Math.min(page, pages)} dari {pages}
      </span>
      {page < pages ? <Link href={link(page + 1)}>Berikutnya →</Link> : <span />}
    </nav>
  );
}

/** "Unduh CSV": a plain link, so it works without JavaScript and the browser shows its own download. */
export function ExportLink({ href, total }: { href: string; total: number }) {
  return (
    <div className="crm-report-actions">
      <a href={href} className="admin-button admin-button-link" download>
        Unduh CSV
      </a>
      {exportIsCapped(total) && (
        <small className="admin-muted">
          File CSV hanya berisi {formatNumber(REPORT_EXPORT_LIMIT)} baris pertama dari {formatNumber(total)}. Persempit filter untuk sisanya.
        </small>
      )}
    </div>
  );
}

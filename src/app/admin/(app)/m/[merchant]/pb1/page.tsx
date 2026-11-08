import { Info } from "lucide-react";
import Link from "next/link";
import type { CSSProperties } from "react";
import { chargeBaseLabel, PB1_NOTICE, PB1_NOTICE_TITLE, PB1_RULE } from "@/lib/reports/labels";
import { hasPermission } from "@/server/auth/policy";
import { filterQuery, parseReportFilter } from "@/server/reports/filters";
import { pb1Report, type Pb1Report } from "@/server/reports/pb1";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../_reports/access";
import { ReportFilters } from "../_reports/ReportFilters";
import { CountUp } from "../crm/_ui/CountUp";
import { formatIdr, formatNumber } from "../crm/_ui/format";
import "../crm/crm.css";
import "../_reports/reports.css";

export const metadata = { title: "Laporan PB1 · Servana Studio" };

export default async function Pb1ReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { db, scope, stores, access } = await requireReportAccess(slug);
  const store = typeof query.store === "string" ? query.store : null;
  const filter = parseReportFilter(query, todayFor(stores, store));
  const base = `/admin/m/${slug}/pb1`;
  const qs = filterQuery(filter);
  const canConfigure = hasPermission(access, "charge.config");
  const chargesLink = `/admin/m/${slug}/charges`;
  const ordersLink = `/admin/m/${slug}/orders?${qs}`;

  let report: Pb1Report | null = null;
  try {
    report = await pb1Report(db, scope, filter);
  } catch (error) {
    // The board's "gagal" state: the filters stay on screen and the next step is one tap.
    console.error("pb1 report failed", error);
  }

  const kpis = report && [
    { label: "PB1 tercatat", value: report.taxAmount, format: "rupiah" as const, note: "jumlah pajak di pesanan dibayar", color: "var(--crm-accent)" },
    { label: "Dasar pajak", value: report.baseAmount, format: "rupiah" as const, note: "yang dikalikan tarif, menurut dasar hitung tiap aturan", color: "var(--crm-warm)" },
    { label: "Pesanan kena pajak", value: report.taxedOrders, format: "number" as const, note: `dari ${formatNumber(report.soldOrders)} pesanan dibayar`, color: "var(--crm-good)" },
  ];

  return (
    <div className="crm reports">
      <header className="crm-head crm-rise">
        <div>
          <h1>Laporan PB1</h1>
          <p className="admin-muted">
            Rekap pajak yang tersimpan di pesanan dibayar, per cabang, untuk dibawa ke konsultan pajak.
            {scope.storeIds && " Hanya cabang yang Anda kelola."}
          </p>
        </div>
      </header>

      <section className="crm-card reports-notice crm-rise" aria-labelledby="pb1-notice-title">
        <Info size={20} aria-hidden="true" />
        <div>
          <h2 id="pb1-notice-title">{PB1_NOTICE_TITLE}</h2>
          <p>{PB1_NOTICE}</p>
        </div>
      </section>

      <ReportFilters action={base} filter={filter} stores={stores} exportHref={`${base}/export?${qs}`} submitLabel="Tampilkan laporan" />

      {!report || !kpis ? (
        <section className="crm-card crm-empty crm-section crm-rise" role="alert">
          <strong>Laporan belum bisa dimuat</strong>
          <span>Tidak ada angka yang berubah. Muat ulang halaman ini; kalau masih gagal, coba lagi beberapa menit lagi.</span>
          <Link href={`${base}?${qs}`}>Muat ulang</Link>
        </section>
      ) : report.activeTaxRules === 0 && report.lines.length === 0 ? (
        <section className="crm-card crm-empty crm-section crm-rise">
          <strong>PB1 belum diatur</strong>
          <span>Belum ada aturan pajak yang aktif di cabang ini, jadi pesanan tidak memuat pajak.</span>
          {canConfigure ? <Link href={chargesLink}>Atur di Pajak &amp; biaya</Link> : <span>Minta pemilik menambahkannya di Pajak &amp; biaya.</span>}
        </section>
      ) : report.lines.length === 0 ? (
        <section className="crm-card crm-empty crm-section crm-rise">
          <strong>Belum ada pajak tercatat di periode ini</strong>
          <span>
            {report.soldOrders === 0
              ? "Belum ada pesanan dibayar di periode ini. Pilih rentang tanggal lain."
              : `${formatNumber(report.soldOrders)} pesanan dibayar tidak memuat pajak. Pilih rentang tanggal lain, atau cek aturan pajaknya.`}
          </span>
          <Link href={ordersLink}>Buka daftar pesanan</Link>
        </section>
      ) : (
        <>
          <div className="crm-grid crm-kpis">
            {kpis.map((kpi, i) => (
              <article key={kpi.label} className="crm-card crm-kpi crm-rise" style={{ "--i": i + 1, "--kpi-color": kpi.color } as CSSProperties}>
                <span className="crm-kpi-label">{kpi.label}</span>
                <span className="crm-kpi-value">
                  <CountUp value={kpi.value} format={kpi.format} />
                </span>
                <span className="crm-kpi-note">{kpi.note}</span>
              </article>
            ))}
          </div>

          <section className="crm-card crm-section crm-rise reports-stores reports-pb1" style={{ "--i": 4, padding: "6px 8px" } as CSSProperties} aria-labelledby="pb1-table-title">
            <header style={{ padding: "12px 10px 0" }}>
              <h2 id="pb1-table-title">Per cabang dan aturan pajak</h2>
              <span className="admin-muted">semua cabang dalam pilihan Anda</span>
            </header>
            <div className="reports-table-scroll" tabIndex={0} role="region" aria-label="Tabel PB1 per cabang, geser ke samping">
              <table className="crm-table">
                <thead>
                  <tr>
                    <th scope="col">Cabang</th>
                    <th scope="col">Aturan pajak</th>
                    <th scope="col">Dasar hitung</th>
                    <th scope="col" className="crm-num">Pesanan (per aturan)</th>
                    <th scope="col" className="crm-num">Dasar pajak</th>
                    <th scope="col" className="crm-num">PB1</th>
                  </tr>
                </thead>
                <tbody>
                  {report.lines.map((l) => (
                    <tr key={`${l.storeId}|${l.code}|${l.name}|${l.base}|${l.rate}|${l.isInclusive}`}>
                      <th scope="row">{l.storeName}</th>
                      <td>
                        {l.name}
                        {l.rate !== null && ` ${l.rate.replace(".", ",")}%`}
                        {l.isInclusive && <small className="admin-muted"> · sudah termasuk di harga</small>}
                      </td>
                      <td>{chargeBaseLabel(l.base)}</td>
                      <td className="crm-num">{formatNumber(l.orders)}</td>
                      <td className="crm-num">{formatIdr(l.baseAmount)}</td>
                      <td className="crm-num">{formatIdr(l.taxAmount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">Jumlah</th>
                    <td />
                    <td />
                    <td className="crm-num">{formatNumber(report.taxedOrders)}</td>
                    <td className="crm-num">{formatIdr(report.baseAmount)}</td>
                    <td className="crm-num">{formatIdr(report.taxAmount)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          <p className="reports-note crm-rise">
            {PB1_RULE} «Total berjalan» berarti pajak dihitung dari subtotal setelah diskon ditambah biaya layanan dan kemasan di atasnya; «Setelah diskon» tidak menyertakan biaya itu. Dasar tiap aturan diatur di{" "}
            {canConfigure ? <Link href={chargesLink}>Pajak &amp; biaya</Link> : "Pajak & biaya"}.
          </p>
        </>
      )}
    </div>
  );
}

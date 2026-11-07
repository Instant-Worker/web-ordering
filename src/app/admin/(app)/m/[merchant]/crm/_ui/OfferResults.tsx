import Link from "next/link";
import type { CSSProperties } from "react";
import { OFFER_PERIODS, summarizeOfferResults, type OfferPeriod, type OfferSourceRow } from "@/lib/crm/offer-results";
import { CountUp } from "./CountUp";
import { formatIdr, formatNumber, formatPercent } from "./format";

const SOURCE_LABELS: Record<OfferSourceRow["source"], { label: string; note: string }> = {
  rule: { label: "Aturan Anda", note: "saran yang Anda buat di bawah" },
  habit: { label: "Kebiasaan pelanggan", note: "menu yang sering dipesan pelanggan itu" },
  pairing: { label: "Sering dibeli bareng", note: "dihitung dari keranjang 180 hari terakhir" },
  popular: { label: "Paling laris", note: "terjual terbanyak di cabang itu" },
};

/**
 * "Hasil rekomendasi dan tawaran": how many offers were shown, taken and bought, and the extra revenue, for 7, 30
 * or 90 days (design "ROB REKOMENDASI", ORD2-18c). Every state is its own card: loading is the page's own loading
 * file, a failed read keeps the rest of the page, and little data shows counts without percentages.
 */
export function OfferResults({
  slug,
  period,
  rows,
  failed,
  unfeaturedHref,
}: {
  slug: string;
  period: OfferPeriod;
  rows: readonly OfferSourceRow[] | null;
  failed: boolean;
  unfeaturedHref: string;
}) {
  const base = `/admin/m/${slug}/saran-tambahan`;
  const picker = (
    <nav className="studio-segments studio-scope" aria-label="Periode hasil">
      {OFFER_PERIODS.map((days) => (
        <Link key={days} href={days === 30 ? base : `${base}?hari=${days}`} aria-current={days === period ? "page" : undefined}>
          <span>{days} hari</span>
        </Link>
      ))}
    </nav>
  );
  const head = (
    <header className="crm-head">
      <h2 style={{ margin: 0 }}>Hasil rekomendasi dan tawaran</h2>
      {picker}
    </header>
  );

  if (failed || rows === null) {
    return (
      <section className="crm-card crm-section crm-rise" role="alert">
        {head}
        <p>Hasilnya belum bisa dimuat. Pesanan dan menu tamu tidak terganggu.</p>
        <Link href={period === 30 ? base : `${base}?hari=${period}`} className="admin-button admin-button-quiet">
          Coba lagi
        </Link>
      </section>
    );
  }
  const total = summarizeOfferResults(rows);
  if (total.shown === 0) {
    return (
      <section className="crm-card crm-section crm-empty crm-rise">
        {head}
        <strong>Belum ada tawaran yang tampil</strong>
        <span>Angkanya muncul setelah tamu melihat rekomendasi di menu atau tawaran di keranjang.</span>
        <Link href={unfeaturedHref} className="admin-button admin-button-quiet">
          Atur rekomendasi di menu
        </Link>
      </section>
    );
  }

  const kpis = [
    { label: "Tampil", value: formatNumber(total.shown), note: total.acceptRate === null || total.sparse ? "kali ditawarkan" : `${formatPercent(total.acceptRate, 1)} diambil tamu` },
    { label: "Ditambah", value: formatNumber(total.accepted), note: "tamu menambah atau membelinya" },
    { label: "Dibeli", value: formatNumber(total.purchased), note: "pesanan selesai yang memuatnya" },
    { label: "Tambahan omzet", value: null, note: total.revenuePerSale === null ? "dari tawaran yang dibeli" : `${formatIdr(total.revenuePerSale)} tiap penjualan` },
  ];

  return (
    <section className="crm-section crm-rise" aria-label="Hasil rekomendasi dan tawaran">
      {head}
      {total.sparse && (
        <p className="crm-hint">Datanya masih sedikit ({formatNumber(total.shown)} tawaran tampil). Angka ditampilkan apa adanya, persentase menyusul setelah lebih banyak tamu.</p>
      )}
      <div className="crm-grid crm-kpis">
        {kpis.map((kpi, i) => (
          <article key={kpi.label} className="crm-card crm-kpi crm-rise" style={{ "--i": i } as CSSProperties}>
            <span className="crm-kpi-label">{kpi.label}</span>
            <span className="crm-kpi-value">{kpi.value ?? <CountUp value={total.revenue} format="rupiah" />}</span>
            <span className="crm-kpi-note">{kpi.note}</span>
          </article>
        ))}
      </div>
      <div className="crm-table-scroll" role="region" aria-label="Hasil per sumber, geser ke samping" tabIndex={0}>
        <table className="crm-table">
          <thead>
            <tr>
              <th scope="col">Sumber</th>
              <th scope="col" className="crm-num">Tampil</th>
              <th scope="col" className="crm-num">Ditambah</th>
              <th scope="col" className="crm-num">Dibeli</th>
              <th scope="col" className="crm-num">Tambahan omzet</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.source}>
                <th scope="row">
                  {SOURCE_LABELS[row.source].label}
                  <small className="admin-muted"> {SOURCE_LABELS[row.source].note}</small>
                </th>
                <td className="crm-num">{formatNumber(row.shown)}</td>
                <td className="crm-num">{formatNumber(row.accepted)}</td>
                <td className="crm-num">{formatNumber(row.purchased)}</td>
                <td className="crm-num">{formatIdr(row.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

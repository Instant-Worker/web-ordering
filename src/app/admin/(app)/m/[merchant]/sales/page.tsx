import Link from "next/link";
import type { CSSProperties } from "react";
import { channelLabel, REFUND_RULE, SALES_RULE } from "@/lib/reports/labels";
import { filterQuery, parseReportFilter } from "@/server/reports/filters";
import { salesReport } from "@/server/reports/sales";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../_reports/access";
import { ReportFilters } from "../_reports/ReportFilters";
import { BarChart, Meters } from "../crm/_ui/Charts";
import { CountUp } from "../crm/_ui/CountUp";
import { formatIdr, formatNumber } from "../crm/_ui/format";
import "../crm/crm.css";
import "../_reports/reports.css";

export const metadata = { title: "Laporan penjualan · Servana Studio" };

const DISHES_SHOWN = 15;

/** "2026-10-01" as "1/10". */
const dayLabel = (date: string) => {
  const [, month, day] = date.split("-");
  return `${Number(day)}/${Number(month)}`;
};

export default async function SalesReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { db, scope, stores } = await requireReportAccess(slug);
  const store = typeof query.store === "string" ? query.store : null;
  const filter = parseReportFilter(query, todayFor(stores, store));
  const report = await salesReport(db, scope, filter);
  const s = report.summary;
  const base = `/admin/m/${slug}/sales`;
  const qs = filterQuery(filter);
  const ordersLink = `/admin/m/${slug}/orders?${qs}`;

  const kpis = [
    { label: "Pesanan", value: s.orders, format: "number" as const, note: s.cancelledOrders ? `yang sudah dibayar; ${formatNumber(s.cancelledOrders)} pesanan batal tidak dihitung` : "yang sudah dibayar", color: "var(--crm-accent)" },
    { label: "Penjualan kotor", value: s.gross, format: "rupiah" as const, note: "jumlah subtotal", color: "var(--crm-accent)" },
    { label: "Diskon", value: s.discounts, format: "rupiah" as const, note: "promo dan diskon kasir", color: "var(--crm-warm)" },
    { label: "Pajak & biaya", value: s.charges, format: "rupiah" as const, note: "pajak, servis, biaya lain", color: "var(--crm-warm)" },
    {
      label: "Penjualan bersih",
      value: s.net,
      format: "rupiah" as const,
      note: s.rounding ? `termasuk pembulatan ${formatIdr(s.rounding)}` : `rata-rata ${formatIdr(s.averageOrder)} per pesanan`,
      color: "var(--crm-good)",
    },
    { label: "Refund", value: s.refunds, format: "rupiah" as const, note: "uang yang kembali ke tamu, sudah tidak masuk penjualan bersih", color: "var(--crm-bad)" },
    { label: "Digratiskan", value: s.compedMenuValue, format: "rupiah" as const, note: `${formatNumber(s.compedOrders)} pesanan digratiskan ke Rp0`, color: "var(--crm-warm)" },
  ];
  // "Pembulatan" only when some branch rounded, so each row reads gross − discount + charges + rounding = net.
  const storeRounding = report.stores.some((r) => r.rounding !== 0);
  const busiest = report.hours.reduce((top, h) => (h.orders > top.orders ? h : top), report.hours[0]);

  return (
    <div className="crm reports">
      <header className="crm-head crm-rise">
        <div>
          <h1>Laporan penjualan</h1>
          <p className="admin-muted">
            {SALES_RULE} {REFUND_RULE}
            {scope.storeIds && " Hanya cabang yang Anda kelola."}
          </p>
        </div>
      </header>

      <ReportFilters action={base} filter={filter} stores={stores} exportHref={`${base}/export?${qs}`} submitLabel="Tampilkan laporan" />

      <div className="crm-grid crm-kpis">
        {kpis.map((kpi, i) => {
          const isDigratiskan = kpi.label === "Digratiskan";
          const compedLink = isDigratiskan && s.compedOrders > 0 ? `${base}/comped?from=${filter.from}&to=${filter.to}` : null;
          if (isDigratiskan && compedLink) {
            return (
              <Link key={kpi.label} href={compedLink} className="crm-card crm-kpi crm-rise" style={{ "--i": i + 1, "--kpi-color": kpi.color } as CSSProperties}>
                <span className="crm-kpi-label">{kpi.label}</span>
                <span className="crm-kpi-value">
                  <CountUp value={kpi.value} format={kpi.format} />
                </span>
                <span className="crm-kpi-note">{kpi.note}</span>
              </Link>
            );
          }
          return (
            <article key={kpi.label} className="crm-card crm-kpi crm-rise" style={{ "--i": i + 1, "--kpi-color": kpi.color } as CSSProperties}>
              <span className="crm-kpi-label">{kpi.label}</span>
              <span className="crm-kpi-value">
                <CountUp value={kpi.value} format={kpi.format} />
              </span>
              <span className="crm-kpi-note">{kpi.note}</span>
            </article>
          );
        })}
      </div>

      {s.orders === 0 && s.unpaidOrders > 0 ? (
        // Orders taken but none paid yet (open bills, counter orders): the store traded (review 5575218478 of #398).
        <section className="crm-card crm-empty crm-section crm-rise" style={{ "--i": 7 } as CSSProperties}>
          <strong>Belum ada penjualan dibayar. {formatNumber(s.unpaidOrders)} pesanan belum dibayar.</strong>
          <span>Penjualan masuk laporan setelah pesanannya dibayar.</span>
          <Link href={ordersLink}>Buka daftar pesanan</Link>
        </section>
      ) : s.orders === 0 ? (
        <section className="crm-card crm-empty crm-section crm-rise" style={{ "--i": 7 } as CSSProperties}>
          <strong>Belum ada penjualan di periode ini</strong>
          <span>Pilih rentang tanggal lain, atau lihat semua pesanan termasuk yang batal di halaman Pesanan.</span>
          <Link href={ordersLink}>Buka daftar pesanan</Link>
        </section>
      ) : (
        <>
          <section className="crm-card crm-section crm-rise" style={{ "--i": 7 } as CSSProperties}>
            <header>
              <h2>Penjualan bersih per hari</h2>
              <Link href={ordersLink}>Lihat pesanan</Link>
            </header>
            <BarChart
              label={`Penjualan bersih ${formatIdr(s.net)} dari ${formatNumber(s.orders)} pesanan dalam ${report.daily.length} hari`}
              data={report.daily.map((d) => ({
                key: d.date,
                axis: dayLabel(d.date),
                value: d.net,
                title: `${dayLabel(d.date)}: ${formatNumber(d.orders)} pesanan, ${formatIdr(d.net)}`,
              }))}
            />
          </section>

          <section className="crm-card crm-section crm-rise" style={{ "--i": 8 } as CSSProperties}>
            <header>
              <h2>Pesanan per jam (jam lokal tiap cabang)</h2>
              <span className="admin-muted">
                paling ramai {String(busiest.hour).padStart(2, "0")}.00-{String(busiest.hour).padStart(2, "0")}.59
              </span>
            </header>
            <BarChart
              label={`Pesanan per jam menurut jam lokal tiap cabang, paling ramai pukul ${busiest.hour} dengan ${formatNumber(busiest.orders)} pesanan`}
              axisEvery={3}
              data={report.hours.map((h) => ({
                key: String(h.hour),
                axis: `${String(h.hour).padStart(2, "0")}`,
                value: h.orders,
                title: `${String(h.hour).padStart(2, "0")}.00: ${formatNumber(h.orders)} pesanan, ${formatIdr(h.net)}`,
              }))}
            />
          </section>

          {report.stores.length > 1 && (
            <section className="crm-card crm-section crm-rise reports-stores" style={{ "--i": 9, padding: "6px 8px" } as CSSProperties} aria-labelledby="sales-stores-title">
              <header style={{ padding: "12px 10px 0" }}>
                <h2 id="sales-stores-title">Per cabang</h2>
                <span className="admin-muted">dari penjualan bersih terbesar</span>
              </header>
              {/* Stores side by side; on a phone the table scrolls inside its card. */}
              <div className="reports-table-scroll" tabIndex={0} role="region" aria-label="Tabel per cabang, geser ke samping">
                <table className="crm-table">
                  <thead>
                    <tr>
                      <th scope="col">Cabang</th>
                      <th scope="col" className="crm-num">Pesanan</th>
                      <th scope="col" className="crm-num">Kotor</th>
                      <th scope="col" className="crm-num">Diskon</th>
                      <th scope="col" className="crm-num">Pajak &amp; biaya</th>
                      {storeRounding && <th scope="col" className="crm-num">Pembulatan</th>}
                      <th scope="col" className="crm-num">Bersih</th>
                      <th scope="col" className="crm-num">Rata-rata</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.stores.map((r) => (
                      <tr key={r.storeId}>
                        <th scope="row">{r.name}</th>
                        <td className="crm-num">{formatNumber(r.orders)}</td>
                        <td className="crm-num">{formatIdr(r.gross)}</td>
                        <td className="crm-num">{r.discounts ? `−${formatIdr(r.discounts)}` : "-"}</td>
                        <td className="crm-num">{r.charges ? formatIdr(r.charges) : "-"}</td>
                        {storeRounding && <td className="crm-num">{r.rounding ? formatIdr(r.rounding) : "-"}</td>}
                        <td className="crm-num">{formatIdr(r.net)}</td>
                        <td className="crm-num">{formatIdr(r.averageOrder)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Semua cabang</th>
                      <td className="crm-num">{formatNumber(s.orders)}</td>
                      <td className="crm-num">{formatIdr(s.gross)}</td>
                      <td className="crm-num">{s.discounts ? `−${formatIdr(s.discounts)}` : "-"}</td>
                      <td className="crm-num">{s.charges ? formatIdr(s.charges) : "-"}</td>
                      {storeRounding && <td className="crm-num">{s.rounding ? formatIdr(s.rounding) : "-"}</td>}
                      <td className="crm-num">{formatIdr(s.net)}</td>
                      <td className="crm-num">{formatIdr(s.averageOrder)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          )}

          <div className="crm-grid crm-two crm-section">
            <section className="crm-card crm-rise" style={{ "--i": 10 } as CSSProperties}>
              <header>
                <h2>Per cara pesan</h2>
                <span className="admin-muted">penjualan bersih</span>
              </header>
              <Meters
                rows={report.channels.map((c) => ({
                  label: channelLabel(c.channel),
                  value: c.net,
                  display: `${formatIdr(c.net)} · ${formatNumber(c.orders)} pesanan`,
                  color: "var(--crm-warm)",
                }))}
              />
            </section>
            <section className="crm-card crm-rise" style={{ "--i": 11 } as CSSProperties}>
              <header>
                <h2>Per metode bayar</h2>
                <span className="admin-muted">{formatIdr(s.paid)} diterima</span>
              </header>
              {report.payments.length ? (
                <Meters
                  rows={report.payments.map((p) => ({
                    label: p.name,
                    value: p.amount,
                    display: `${formatIdr(p.amount)} · ${formatNumber(p.count)}×`,
                    color: "var(--crm-good)",
                  }))}
                />
              ) : (
                <p className="admin-muted">Belum ada pembayaran lunas di periode ini.</p>
              )}
            </section>
          </div>

          <section className="crm-card crm-section crm-rise" style={{ "--i": 12, padding: "6px 8px" } as CSSProperties}>
            <header style={{ padding: "12px 10px 0" }}>
              <h2>Per item menu</h2>
              <span className="admin-muted">
                {report.dishes.length > DISHES_SHOWN ? `${DISHES_SHOWN} teratas dari ${formatNumber(report.dishes.length)}, semua ada di CSV` : "harga item termasuk pilihan tamu"}
              </span>
            </header>
            <table className="crm-table">
              <thead>
                <tr>
                  <th scope="col">Item menu</th>
                  <th scope="col" className="crm-num">
                    Qty
                  </th>
                  <th scope="col" className="crm-num">
                    Penjualan
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.dishes.slice(0, DISHES_SHOWN).map((d) => (
                  <tr key={d.dishId}>
                    <td>{d.name}</td>
                    <td className="crm-num">{formatNumber(d.qty)}</td>
                    <td className="crm-num">{formatIdr(d.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}

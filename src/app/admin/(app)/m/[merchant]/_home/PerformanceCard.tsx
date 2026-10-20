import Link from "next/link";
import type { CSSProperties } from "react";
import { TrendingDown, TrendingUp, Minus, Sparkles } from "lucide-react";
import { formatChange, type Change } from "@/lib/reports/change";
import { channelLabel } from "@/lib/reports/labels";
import type { Period, WeeklyPerformance } from "@/server/reports/performance";
import { CountUp } from "../crm/_ui/CountUp";
import { formatIdr, formatNumber } from "../crm/_ui/format";

const dayMonth = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("id-ID", { weekday: "short", timeZone: "UTC" });
const asDate = (date: string) => new Date(`${date}T00:00:00Z`);

/** "1 Okt - 7 Okt". Business dates are calendar dates, so they are formatted in UTC. */
const range = (period: Period) => `${dayMonth.format(asDate(period.from))} - ${dayMonth.format(asDate(period.to))}`;

const trendOf = (change: Change) => (change.kind === "new" ? "new" : change.kind === "none" || change.percent === 0 ? "flat" : change.percent > 0 ? "up" : "down");

/** The change in words, for screen readers: "naik 12%", "turun 8%". */
function changeWords(change: Change): string {
  if (change.kind === "new") return "baru, 7 hari sebelumnya tidak ada penjualan";
  if (change.kind === "none" || change.percent === 0) return "tidak berubah";
  return `${change.percent > 0 ? "naik" : "turun"} ${Math.abs(change.percent)}%`;
}

/** The change as a chip: an icon and the visible figure, the direction in words for screen readers. */
function ChangeChip({ change }: { change: Change }) {
  const trend = trendOf(change);
  const Icon = trend === "up" ? TrendingUp : trend === "down" ? TrendingDown : trend === "new" ? Sparkles : Minus;
  return (
    <span className="perf-change" data-trend={trend}>
      <Icon size={14} aria-hidden="true" />
      <span aria-hidden="true">{formatChange(change)}</span>
      <span className="sr-only">{changeWords(change)}</span>
    </span>
  );
}

/** Daily net sales of the current period as a small line, with every day named for screen readers. */
function Sparkline({ daily }: { daily: WeeklyPerformance["daily"] }) {
  const width = 280;
  const height = 64;
  const pad = 6;
  const max = Math.max(1, ...daily.map((d) => d.net));
  const step = (width - pad * 2) / Math.max(1, daily.length - 1);
  const points = daily.map((d, i) => [pad + i * step, height - pad - (d.net / max) * (height - pad * 2)] as const);
  const line = points.map(([x, y]) => `${x},${y}`).join(" ");
  const area = `${pad},${height - pad} ${line} ${pad + (daily.length - 1) * step},${height - pad}`;
  const label = daily.map((d) => `${weekday.format(asDate(d.date))} ${dayMonth.format(asDate(d.date))}: ${formatIdr(d.net)}`).join("; ");
  return (
    <figure className="perf-spark">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Penjualan bersih per hari. ${label}`}>
        <polygon className="perf-spark-area" points={area} />
        <polyline className="perf-spark-line" points={line} pathLength={1} />
        {points.map(([x, y], i) => (
          <circle key={daily[i].date} className="perf-spark-dot" cx={x} cy={y} r={2.5} style={{ "--i": i } as CSSProperties}>
            <title>{`${dayMonth.format(asDate(daily[i].date))}: ${formatIdr(daily[i].net)}, ${formatNumber(daily[i].orders)} pesanan`}</title>
          </circle>
        ))}
      </svg>
      <figcaption aria-hidden="true">
        {daily.map((d) => (
          <span key={d.date}>{weekday.format(asDate(d.date))}</span>
        ))}
      </figcaption>
    </figure>
  );
}

/**
 * Studio home's "how did the week go": the last 7 completed business days against the 7 before, for
 * the stores the staff member can see. Every figure links on to the sales report for the same days.
 */
export function PerformanceCard({ slug, performance: p }: { slug: string; performance: WeeklyPerformance }) {
  const sales = `/admin/m/${slug}/sales`;
  const reportLink = (storeId?: string) => {
    const query = new URLSearchParams();
    if (storeId) query.set("store", storeId);
    query.set("from", p.current.from);
    query.set("to", p.current.to);
    return `${sales}?${query}`;
  };
  const { current, previous } = p.totals;

  if (p.empty) {
    return (
      <section className="crm-card perf crm-rise" aria-labelledby="perf-title">
        <header>
          <h2 id="perf-title">Performa 7 hari terakhir</h2>
        </header>
        <div className="crm-empty">
          <strong>Belum ada penjualan dalam 14 hari usaha terakhir</strong>
          <span>
            Ringkasan ini membandingkan {range(p.current)} dengan {range(p.previous)}. Penjualan hari ini baru masuk besok; untuk melihatnya sekarang,
            buka laporan penjualan.
          </span>
          <Link href={sales}>Buka laporan penjualan</Link>
        </div>
      </section>
    );
  }

  const kpis = [
    { label: "Penjualan bersih", value: current.net, previous: formatIdr(previous.net), format: "rupiah" as const, change: p.change.net },
    { label: "Pesanan", value: current.orders, previous: formatNumber(previous.orders), format: "number" as const, change: p.change.orders },
    { label: "Rata-rata per pesanan", value: current.averageOrder, previous: formatIdr(previous.averageOrder), format: "rupiah" as const, change: p.change.averageOrder },
  ];

  return (
    <section className="crm-card perf crm-rise" aria-labelledby="perf-title">
      <header>
        <div>
          <h2 id="perf-title">Performa 7 hari terakhir</h2>
          <p className="admin-muted">
            {range(p.current)} dibanding {range(p.previous)}. Hari ini belum dihitung.
          </p>
        </div>
        <Link className="perf-link" href={reportLink()}>
          Lihat laporan
        </Link>
      </header>

      <div className="perf-kpis">
        {kpis.map((kpi, i) => (
          <div key={kpi.label} className="perf-kpi crm-rise" style={{ "--i": i + 1 } as CSSProperties}>
            <span className="crm-kpi-label">{kpi.label}</span>
            <span className="perf-kpi-value">
              <CountUp value={kpi.value} format={kpi.format} />
            </span>
            <span className="perf-kpi-foot">
              <ChangeChip change={kpi.change} />
              <span className="perf-previous">sebelumnya {kpi.previous}</span>
            </span>
          </div>
        ))}
      </div>

      <div className="perf-middle">
        <Sparkline daily={p.daily} />
        <dl className="perf-highlights">
          <div>
            <dt>Item terlaris</dt>
            <dd>
              {p.topDish ? (
                <>
                  {p.topDish.name} <small>{formatNumber(p.topDish.qty)} terjual</small>
                </>
              ) : current.orders ? (
                "Ada pesanan, tanpa item tercatat"
              ) : (
                "Belum ada penjualan dibayar"
              )}
            </dd>
          </div>
          <div>
            <dt>Cara pesan teratas</dt>
            <dd>
              {p.topChannel ? (
                <>
                  {channelLabel(p.topChannel.channel)}{" "}
                  <small>
                    {formatIdr(p.topChannel.net)} · {formatNumber(p.topChannel.orders)} pesanan
                  </small>
                </>
              ) : (
                "Belum ada penjualan dibayar"
              )}
            </dd>
          </div>
        </dl>
      </div>

      {p.stores.length > 0 && (
        <table className="crm-table perf-stores">
          <caption className="sr-only">Penjualan bersih per cabang, {range(p.current)}</caption>
          <thead>
            <tr>
              <th scope="col">Cabang</th>
              <th scope="col" className="crm-num">
                Penjualan bersih
              </th>
              <th scope="col" className="crm-num">
                Pesanan
              </th>
              <th scope="col" className="crm-num">
                Perubahan
              </th>
            </tr>
          </thead>
          <tbody>
            {p.stores.map((store) => (
              <tr key={store.storeId}>
                <th scope="row">
                  <Link href={reportLink(store.storeId)}>{store.name}</Link>
                </th>
                <td className="crm-num" data-label="Penjualan bersih">{formatIdr(store.current.net)}</td>
                <td className="crm-num" data-label="Pesanan">{formatNumber(store.current.orders)}</td>
                <td className="crm-num" data-label="Perubahan">
                  <ChangeChip change={store.change} />
                  <small className="perf-previous perf-store-previous">sebelumnya {formatIdr(store.previous.net)}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

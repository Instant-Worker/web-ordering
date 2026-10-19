import { Download, Plus, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { COST_CATEGORIES, COST_CATEGORY_LABELS } from "@/lib/pnl/proration";
import { hasPermission } from "@/server/auth/policy";
import { addDays, filterQuery, type ReportFilter } from "@/server/reports/filters";
import { formatShare, parsePnlFilter, pnlNotes, pnlRows, profitAndLoss, type PnlColumn } from "@/server/pnl/report";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../_reports/access";
import { formatIdr } from "../crm/_ui/format";
import "../crm/crm.css";
import "../_reports/reports.css";
import "./profit.css";

/** Rows shown in red when below zero: a loss. Costs are negative by sign, not a loss. */
const PROFIT_ROWS = new Set(["net", "grossProfit", "operatingProfit"]);

export const metadata = { title: "Laba rugi · Servana Studio" };

const shortDate = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const at = (date: string) => new Date(`${date}T00:00:00Z`);

/** "1–16 Okt 2026", or one date. */
function periodLabel(from: string, to: string): string {
  if (from === to) return fullDate.format(at(from));
  return `${shortDate.format(at(from))} – ${fullDate.format(at(to))}`;
}

/** Whole rupiah with a real minus sign, so a loss reads as one. */
function money(value: number): string {
  if (value === 0) return "Rp0";
  return value < 0 ? `−${formatIdr(-value)}` : formatIdr(value);
}

function presets(today: string): { label: string; from: string; to: string }[] {
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(monthStart, -1);
  return [
    { label: "Kemarin", from: addDays(today, -1), to: addDays(today, -1) },
    { label: "7 hari", from: addDays(today, -6), to: today },
    { label: "Bulan ini", from: monthStart, to: today },
    { label: "Bulan lalu", from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd },
  ];
}

function linkFor(base: string, filter: ReportFilter, from: string, to: string): string {
  const query = filterQuery({ ...filter, from, to, channel: null });
  return `${base}?${query}`;
}

export default async function ProfitPage({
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
  const today = todayFor(stores, store);
  const filter = parsePnlFilter(query, today);
  const report = await profitAndLoss(db, scope, filter);
  const base = `/admin/m/${slug}/profit`;
  const qs = filterQuery({ ...filter, channel: null });
  const canRecord = hasPermission(access, "expense.manage");
  const columns: PnlColumn[] = report.all ? [...report.stores, report.all] : report.stores;
  const total = report.all ?? report.stores[0];
  const rows = pnlRows(report);
  const notes = pnlNotes(report);
  const losing = report.stores.filter((s) => s.operatingProfit < 0).sort((a, b) => a.operatingProfit - b.operatingProfit);
  const coverage = total?.coverageBp ?? null;
  const scopeLabel = filter.storeId ? (report.stores[0]?.name ?? "cabang ini") : scope.storeIds ? "cabang yang Anda kelola" : "semua cabang";

  const kpis = total
    ? [
        // The P&L keeps the day close's rule (COUNTED, ADR-052): unpaid orders count here, unlike Laporan (#372).
        { label: "Penjualan bersih", value: money(total.net), note: "termasuk pesanan belum dibayar, seperti tutup hari; tanpa PB1, service charge, dan pesanan uji" },
        {
          label: "Food cost",
          // Part-costed: the figure carries its coverage, so it never reads as the whole ingredient cost.
          value:
            total.costedSales === 0 && total.itemSales > 0
              ? "Belum ada resep"
              : coverage !== null && coverage < 10_000
                ? `${money(total.foodCost)} · resep ${formatShare(coverage)}`
                : money(total.foodCost),
          note:
            total.costedSales === 0
              ? "belum ada menu terjual yang punya resep"
              : total.net > 0
              ? `${formatShare(Math.round((total.foodCost * 10_000) / total.net))} dari penjualan`
              : "dari menu yang punya resep",
        },
        {
          label: "Biaya operasional",
          value: money(total.opex),
          note: COST_CATEGORIES.filter((c) => total.costs[c] > 0)
            .map((c) => COST_CATEGORY_LABELS[c].toLowerCase())
            .join(", ") || "belum ada biaya tercatat",
        },
        {
          label: "Laba operasional",
          value: money(total.operatingProfit),
          note: losing.length && report.stores.length > 1 ? `${losing[0].name} rugi ${formatIdr(-losing[0].operatingProfit)}` : total.operatingProfit < 0 ? "rugi di periode ini" : "setelah food cost dan biaya",
          bad: total.operatingProfit < 0,
        },
      ]
    : [];

  return (
    <div className="crm reports pnl">
      <header className="crm-head crm-rise">
        <div>
          <h1>Laba rugi</h1>
          <p className="admin-muted">
            {periodLabel(filter.from, filter.to)} · {scopeLabel}
          </p>
        </div>
      </header>

      <form className="crm-card reports-filters crm-rise" role="search" aria-label="Periode laba rugi" action={base}>
        <nav aria-label="Periode cepat" className="pnl-chips">
          {presets(today).map((p) => {
            const current = p.from === filter.from && p.to === filter.to;
            return (
              <Link key={p.label} href={linkFor(base, filter, p.from, p.to)} className="pnl-chip" aria-current={current ? "page" : undefined}>
                {p.label}
              </Link>
            );
          })}
        </nav>
        <div className="reports-fields">
          {stores.length > 1 && (
            <label>
              Cabang
              <select name="store" defaultValue={filter.storeId ?? ""}>
                <option value="">{scope.storeIds ? "Semua cabang saya" : "Semua cabang"}</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Dari
            <input type="date" name="from" defaultValue={filter.from} required />
          </label>
          <label>
            Sampai
            <input type="date" name="to" defaultValue={filter.to} required />
          </label>
        </div>
        <div className="reports-actions">
          <button type="submit" className="admin-button">
            Tampilkan
          </button>
          <a href={`${base}/export?${qs}`} className="admin-button admin-button-quiet reports-export" download>
            <Download size={16} aria-hidden="true" />
            Ekspor CSV
          </a>
          {canRecord && (
            <Link href={`/admin/m/${slug}/costs`} className="admin-button admin-button-quiet reports-export">
              <Plus size={16} aria-hidden="true" />
              Catat biaya
            </Link>
          )}
        </div>
      </form>

      {!total ? (
        <section className="crm-card crm-empty crm-section">
          <strong>Tidak ada cabang untuk ditampilkan</strong>
          <span>Pilih cabang lain, atau minta pemilik menambahkan cabang ke akses Anda.</span>
        </section>
      ) : (
        <>
          <div className="crm-grid crm-kpis">
            {kpis.map((kpi) => (
              <article key={kpi.label} className="crm-card crm-kpi" data-bad={kpi.bad ? "" : undefined}>
                <span className="crm-kpi-label">{kpi.label}</span>
                <span className="crm-kpi-value pnl-kpi-value">{kpi.value}</span>
                <span className="crm-kpi-note">{kpi.note}</span>
              </article>
            ))}
          </div>

          {total.itemSales > 0 && coverage !== null && coverage < 10_000 && (
            <div className="pnl-banner" role="note">
              <TriangleAlert size={20} aria-hidden="true" />
              <p>
                Food cost baru mencakup {formatShare(coverage)} penjualan.
                {report.uncostedDishes > 0 && ` ${report.uncostedDishes} menu terjual tanpa resep,`} jadi laba sebenarnya bisa lebih kecil.
              </p>
              {hasPermission(access, "menu.write") && (
                <Link href={`/admin/m/${slug}/menu`} className="admin-button admin-button-quiet">
                  Lengkapi resep
                </Link>
              )}
            </div>
          )}

          <section className="crm-card pnl-section pnl-wide" aria-label="Laba rugi per cabang">
            <div className="crm-table-scroll">
              <table className="crm-table pnl-table">
                <caption className="admin-visually-hidden">
                  Laba rugi {periodLabel(filter.from, filter.to)}, dalam rupiah
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Rupiah</th>
                    {columns.map((c) => (
                      <th key={c.storeId ?? "all"} scope="col" className="crm-num">
                        {c.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} data-total={r.total ? "" : undefined} data-indent={r.indent ? "" : undefined}>
                      <th scope="row">{r.label}</th>
                      {r.values.map((v, i) => (
                        <td key={i} className="crm-num" data-bad={typeof v === "number" && PROFIT_ROWS.has(r.key) && v < 0 ? "" : undefined}>
                          {typeof v === "number" ? money(v) : v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="pnl-cards">
            {columns.map((c) => (
              <section key={c.storeId ?? "all"} className="crm-card pnl-section" aria-label={`Laba rugi ${c.name}`}>
                <h2>{c.name}</h2>
                <dl>
                  {rows.map((r) => {
                    const v = r.values[columns.indexOf(c)];
                    return (
                      <div key={r.key} data-total={r.total ? "" : undefined} data-indent={r.indent ? "" : undefined}>
                        <dt>{r.label}</dt>
                        <dd data-bad={typeof v === "number" && PROFIT_ROWS.has(r.key) && v < 0 ? "" : undefined}>{typeof v === "number" ? money(v) : v}</dd>
                      </div>
                    );
                  })}
                </dl>
              </section>
            ))}
          </div>

          <ul className="pnl-notes">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

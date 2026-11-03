import Link from "next/link";
import type { CSSProperties } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { isReversedRange, REVERSED_RANGE_MESSAGE } from "@/lib/recon/range";
import { explainedLine, reasonSentence, STATUS_TEXT, STATUS_TONE } from "@/lib/recon/text";
import { hasPermission } from "@/server/auth/policy";
import { listLevel1, type ReconRow } from "@/server/recon/level1";
import { filterQuery, parseReportFilter } from "@/server/reports/filters";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../_reports/access";
import { formatDate, formatNumber } from "../crm/_ui/format";
import { explainAction, undoExplainAction } from "./actions";
import { ExplainForm } from "./ExplainForm";
import "../crm/crm.css";
import "../_reports/reports.css";
import "./recon.css";

export const metadata = { title: "Rekonsiliasi · Servana Studio" };

const VIEWS = { perhatian: "Perlu perhatian", dijelaskan: "Sudah dijelaskan", cocok: "Cocok", cek_status: "Lewat cek status" } as const;
type View = keyof typeof VIEWS;
/** A long list is cut here so the page stays light; the cards above count every row. */
const SHOWN = 200;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const sum = (rows: readonly ReconRow[]) => rows.reduce((total, r) => total + r.amount, 0);
const dateOf = (iso: string) => formatDate(new Date(`${iso}T00:00:00+07:00`));

export default async function ReconciliationPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { db, scope, stores, access } = await requireReportAccess(slug, "recon.read");
  const store = typeof query.store === "string" ? query.store : null;
  const filter = parseReportFilter(query, todayFor(stores, store));
  const view: View = typeof query.tampil === "string" && query.tampil in VIEWS ? (query.tampil as View) : "perhatian";
  const canMark = hasPermission(access, "recon.upload");
  // A store filter outside the viewer's stores lists nothing (listLevel1 narrows by the viewer's stores).
  // Reversed dates are refused, not swapped (T-REK-41): the form stays, no list is read.
  const reversed = isReversedRange(first(query.from), first(query.to));
  const rows = reversed ? [] : await listLevel1(db, scope, filter);

  const matched = rows.filter((r) => r.status === "cocok");
  const open = rows.filter((r) => r.status !== "cocok" && !r.explained);
  const explained = rows.filter((r) => r.status !== "cocok" && r.explained);
  // A filter, not an alarm: payments Midtrans confirmed to a status check without a stored notification. They are cocok.
  const statusChecked = matched.filter((r) => r.reason === "cek_status");
  const lists: Record<View, ReconRow[]> = { perhatian: open, dijelaskan: explained, cocok: matched, cek_status: statusChecked };
  const shown = lists[view].slice(0, SHOWN);
  const base = `/admin/m/${slug}/reconciliation`;
  const link = (tampil: View) => `${base}?${new URLSearchParams([...filterQuery(filter), ["tampil", tampil]])}`;
  const counts: Record<View, number> = { perhatian: open.length, dijelaskan: explained.length, cocok: matched.length, cek_status: statusChecked.length };

  return (
    <div className="crm reports">
      <header className="crm-head crm-rise">
        <div>
          <h1>Rekonsiliasi</h1>
          <p className="admin-muted">
            QRIS lewat Midtrans.{scope.storeIds && " Hanya cabang yang Anda kelola."}
          </p>
        </div>
      </header>

      <p className="recon-info" role="note">
        <strong>Yang dicek di sini:</strong> pesanan lunas lewat Midtrans dengan notifikasi pembayaran Midtrans yang tersimpan di Servana. Laporan pencairan
        Midtrans belum dibaca dan mutasi bank belum dicek, jadi ini belum bukti uangnya sudah dicairkan atau sudah masuk rekening.
      </p>

      <form className="crm-card reports-filters crm-rise" role="search" aria-label="Filter" action={base}>
        <div className="reports-fields">
          {stores.length > 1 && (
            <label>
              Cabang
              <select name="store" defaultValue={filter.storeId ?? ""}>
                <option value="">Semua cabang</option>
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
        </div>
      </form>

      {reversed && (
        <p className="recon-error" role="alert">
          {REVERSED_RANGE_MESSAGE}
        </p>
      )}

      {!reversed && (
        <>
      <section className="recon-cards crm-rise" aria-label="Ringkasan" style={{ "--i": 2 } as CSSProperties}>
        <div className="crm-card">
          <span className="recon-card-label">Cocok</span>
          <strong>{formatNumber(matched.length)}</strong>
          <small>{formatIdr(sum(matched))}</small>
        </div>
        <div className="crm-card">
          <span className="recon-card-label">Perlu dicek</span>
          <strong>{formatNumber(open.length)}</strong>
          <small>{formatIdr(sum(open))} terkait</small>
        </div>
      </section>
      <p className="reports-note">
        {dateOf(filter.from)} sampai {dateOf(filter.to)} · pencairan dan potongan Midtrans muncul setelah laporan Midtrans bisa diunggah.
      </p>

      <nav className="recon-views" aria-label="Tampilan daftar">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Link key={v} href={link(v)} aria-current={v === view ? "page" : undefined}>
            {VIEWS[v]} {formatNumber(counts[v])}
          </Link>
        ))}
      </nav>
        </>
      )}

      {reversed ? null : shown.length === 0 ? (
        <section className="crm-card crm-empty crm-rise">
          <strong>
            {rows.length === 0
              ? "Belum ada pembayaran Midtrans di rentang ini"
              : view === "perhatian"
                ? "Tidak ada yang perlu dilihat"
                : view === "dijelaskan"
                  ? "Belum ada yang ditandai sudah dijelaskan"
                  : view === "cek_status"
                    ? "Tidak ada yang dikonfirmasi lewat cek status"
                    : "Belum ada yang cocok"}
          </strong>
          <span>
            {rows.length === 0
              ? "Pesanan tunai, EDC, dan pesanan uji tidak ikut dicek."
              : view === "perhatian"
                ? "Semua pembayaran di rentang ini cocok atau sudah dijelaskan."
                : "Ganti tampilan atau rentang tanggal."}
          </span>
        </section>
      ) : (
        <ul className="anomaly-list" aria-label={VIEWS[view]}>
          {shown.map((r) => (
            <li key={r.matchKey} className="crm-card anomaly-card recon-row">
              <header>
                <div>
                  <h2>Pesanan {r.orderNo}</h2>
                  <small>
                    {r.storeName} · {dateOf(r.businessDate)}
                  </small>
                </div>
                <span className="reports-badges">
                  <strong className="recon-amount">{formatIdr(r.amount)}</strong>
                  <span className="crm-status" data-tone={STATUS_TONE[r.status]}>
                    {STATUS_TEXT[r.status]}
                  </span>
                </span>
              </header>
              <p>{reasonSentence(r, formatIdr)}</p>
              {r.explained && (
                <p className="recon-explained">
                  {explainedLine(r.explained.byName, r.explained.at, r.explained.note)}
                </p>
              )}
              {canMark && r.status !== "cocok" && (
                <ExplainForm
                  orderNo={r.orderNo}
                  explained={Boolean(r.explained)}
                  explain={explainAction.bind(null, slug, r.matchKey)}
                  undo={undoExplainAction.bind(null, slug, r.matchKey)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {!reversed && counts[view] > SHOWN && <p className="reports-note">Menampilkan {SHOWN} pertama dari {formatNumber(counts[view])}. Persempit rentang tanggal untuk melihat sisanya.</p>}
      {!canMark && !reversed && <p className="reports-note">Hanya pemilik yang bisa menandai selisih sudah dijelaskan.</p>}
    </div>
  );
}

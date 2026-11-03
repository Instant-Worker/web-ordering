import Link from "next/link";
import type { CSSProperties } from "react";
import { formatIdr } from "@/lib/ordering/cart";
import { isReversedRange, REVERSED_RANGE_MESSAGE } from "@/lib/recon/range";
import { MIDTRANS_PRESET_ASSUMED } from "@/server/payments/midtrans/recon-presets";
import { reasonSentence, reasonSentence2, STATUS2_TEXT, STATUS2_TONE, STATUS_TEXT, STATUS_TONE } from "@/lib/recon/text";
import { hasPermission } from "@/server/auth/policy";
import { listLevel1, type ReconRow } from "@/server/recon/level1";
import { listLevel2 } from "@/server/recon/level2";
import { lastUpload, savedMap } from "@/server/recon/upload";
import { filterQuery, parseReportFilter } from "@/server/reports/filters";
import { todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../_reports/access";
import { formatDate, formatNumber } from "../crm/_ui/format";
import { explainAction, saveLateAction, undoExplainAction, uploadAction } from "./actions";
import { ExplainForm } from "./ExplainForm";
import { LateForm } from "./LateForm";
import { UploadForm } from "./UploadForm";
import "../crm/crm.css";
import "../_reports/reports.css";
import "./recon.css";

export const metadata = { title: "Rekonsiliasi · Servana Studio" };

const VIEWS = { perhatian: "Perlu perhatian", dijelaskan: "Sudah dijelaskan", cocok: "Cocok", cek_status: "Lewat cek status" } as const;
type View = keyof typeof VIEWS;
/** A long list is cut here so the page stays light; the cards above count every row. */
const SHOWN = 200;

const sum = (rows: readonly { amount: number }[]) => rows.reduce((total, r) => total + r.amount, 0);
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
  // T-REK-41: a reversed range is refused with a message; the shared filter would otherwise swap it silently.
  const reversed = isReversedRange(typeof query.from === "string" ? query.from : null, typeof query.to === "string" ? query.to : null);
  const rows = reversed ? [] : await listLevel1(db, scope, filter);
  const l2 = reversed ? null : await listLevel2(db, scope, filter, todayFor(stores, store));
  const canUpload = canMark;
  const { at: newest, stale } = await lastUpload(db, scope.merchantId);
  const unsettled = l2?.rows.filter((r) => r.status === "belum_dicairkan") ?? [];
  const withFee = l2?.rows.filter((r) => r.fee !== null) ?? [];
  const attention2 = l2?.rows.filter((r) => r.status === "selisih_jumlah" || r.status === "belum_dicairkan" || r.status === "refund_chargeback") ?? [];
  const maps = canUpload
    ? { transaction_report: await savedMap(db, scope.merchantId, "transaction_report"), payout_report: await savedMap(db, scope.merchantId, "payout_report") }
    : null;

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
        <strong>Yang dicek di sini:</strong> pesanan lunas lewat Midtrans dengan notifikasi pembayaran Midtrans yang tersimpan di Servana
        {l2?.hasData
          ? ", lalu dengan laporan Midtrans yang Anda unggah. Mutasi bank belum dicek, jadi pencairan terbukti dari laporan Midtrans, bukan dari rekening Anda."
          : ". Laporan pencairan Midtrans belum dibaca dan mutasi bank belum dicek, jadi ini belum bukti uangnya sudah dicairkan atau sudah masuk rekening."}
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
        <p className="admin-error" role="alert">
          {REVERSED_RANGE_MESSAGE}
        </p>
      )}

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
        {l2?.hasData && (
          <div className="crm-card">
            <span className="recon-card-label">Belum dicairkan</span>
            <strong>{formatNumber(unsettled.length)}</strong>
            <small>{formatIdr(sum(unsettled))} belum ada di laporan Midtrans</small>
          </div>
        )}
        {withFee.length > 0 && (
          <div className="crm-card">
            <span className="recon-card-label">Potongan Midtrans</span>
            <strong>{formatIdr(withFee.reduce((total, r) => total + (r.fee ?? 0), 0))}</strong>
            <small>
              dari {formatNumber(withFee.length)} pembayaran yang laporannya memuat potongan
              {l2 && withFee.length < l2.rows.length ? `; ${formatNumber(l2.rows.length - withFee.length)} lainnya tanpa angka potongan di laporan` : ""}
            </small>
          </div>
        )}
      </section>
      <p className="reports-note">
        {dateOf(filter.from)} sampai {dateOf(filter.to)}
        {l2?.hasData
          ? ` · laporan Midtrans yang sudah diunggah mencakup tanggal pencairan ${l2.coverage ? `${dateOf(l2.coverage.from)} sampai ${dateOf(l2.coverage.to)}` : "yang belum terbaca"}; pembayaran di luar itu bisa tampak belum dicairkan.`
          : " · pencairan dan potongan Midtrans muncul setelah laporan Midtrans diunggah."}
      </p>

      <nav className="recon-views" aria-label="Tampilan daftar">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Link key={v} href={link(v)} aria-current={v === view ? "page" : undefined}>
            {VIEWS[v]} {formatNumber(counts[v])}
          </Link>
        ))}
      </nav>

      {shown.length === 0 ? (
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
                  Sudah dijelaskan oleh {r.explained.byName ?? "staf"} pada {formatDate(r.explained.at)}
                  {r.explained.note ? `: ${r.explained.note}` : "."}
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
      {counts[view] > SHOWN && <p className="reports-note">Menampilkan {SHOWN} pertama dari {formatNumber(counts[view])}. Persempit rentang tanggal untuk melihat sisanya.</p>}

      {l2?.hasData && (
        <section className="recon-l2" aria-labelledby="recon-l2-title">
          <h2 id="recon-l2-title">Pencairan Midtrans</h2>
          <p className="admin-muted">
            Dicocokkan dengan laporan yang diunggah lewat id pesanan. {formatNumber(l2.rows.filter((r) => r.status === "cocok").length)} sudah dicairkan,{" "}
            {formatNumber(l2.rows.filter((r) => r.status === "menunggu").length)} masih menunggu.
          </p>
          {attention2.length + l2.unknown.length === 0 ? (
            <p className="crm-card">Tidak ada selisih pencairan di rentang ini.</p>
          ) : (
            <ul className="anomaly-list" aria-label="Perlu perhatian, pencairan">
              {attention2.slice(0, SHOWN).map((r) => (
                <li key={r.paymentId} className="crm-card anomaly-card recon-row">
                  <header>
                    <div>
                      <h3>Pesanan {r.orderNo}</h3>
                      <small>
                        {r.storeName} · {dateOf(r.businessDate)}
                      </small>
                    </div>
                    <span className="reports-badges">
                      <strong className="recon-amount">{formatIdr(r.amount)}</strong>
                      <span className="crm-status" data-tone={STATUS2_TONE[r.status]}>
                        {STATUS2_TEXT[r.status]}
                      </span>
                    </span>
                  </header>
                  <p>{reasonSentence2(r, formatIdr, r.lateDays)}</p>
                </li>
              ))}
              {l2.unknown.map((u) => (
                <li key={u.id} className="crm-card anomaly-card recon-row">
                  <header>
                    <div>
                      <h3>{u.orderId ?? u.transactionId}</h3>
                      <small>{u.settledOn ? dateOf(u.settledOn) : "Tanpa tanggal pencairan"}</small>
                    </div>
                    <span className="reports-badges">
                      <strong className="recon-amount">{formatIdr(u.gross)}</strong>
                      <span className="crm-status" data-tone="warn">
                        Tidak dikenal
                      </span>
                    </span>
                  </header>
                  <p>Ada di laporan Midtrans, tetapi tidak ada pembayaran Midtrans dengan id ini di Servana.</p>
                </li>
              ))}
            </ul>
          )}
          {l2.unknownCount > l2.unknown.length && <p className="reports-note">Menampilkan {l2.unknown.length} baris tidak dikenal pertama dari {formatNumber(l2.unknownCount)}.</p>}
        </section>
      )}

      <section className="crm-card recon-upload-box" aria-labelledby="recon-upload-title">
        <h2 id="recon-upload-title">Unggah laporan Midtrans</h2>
        <p>
          {newest ? `Data terakhir masuk: ${formatDate(newest)}.` : "Belum ada laporan Midtrans yang diunggah."}
          {stale && " Sudah lebih dari 7 hari tanpa unggahan; unduh laporan terbaru dari dashboard Midtrans."}
        </p>
        {maps && (
          <>
            <p className="admin-muted">
              Unduh dari dashboard Midtrans: laporan transaksi (Transactions, ekspor CSV, paling lama 30 hari per unduhan) dan payout report (Billings, Transfer History, CSV). Payout report
              datang sebagai berkas 7zip berpassword lewat email: ekstrak dulu, lalu unggah CSV-nya. Berkas tidak disimpan di Servana, hanya barisnya.
            </p>
            <UploadForm
              action={uploadAction.bind(null, slug)}
              maps={{ transaction_report: maps.transaction_report.map, payout_report: maps.payout_report.map }}
              saved={{ transaction_report: maps.transaction_report.saved, payout_report: maps.payout_report.saved }}
              assumed={MIDTRANS_PRESET_ASSUMED}
            />
            {l2 && <LateForm action={saveLateAction.bind(null, slug)} value={l2.lateDays} />}
          </>
        )}
      </section>

      {!canMark && <p className="reports-note">Hanya pemilik yang bisa menandai selisih sudah dijelaskan.</p>}
    </div>
  );
}

import Link from "next/link";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { cashierNumbers, listFlaggedShifts, shortDate, THRESHOLDS_LIMITED_MESSAGE, thresholdPanel } from "@/server/anomaly/shifts";
import { hasPermission } from "@/server/auth/policy";
import { parseReportFilter } from "@/server/reports/filters";
import { storesFor, todayFor } from "@/server/reports/scope";
import { requireReportAccess } from "../_reports/access";
import { formatNumber } from "../crm/_ui/format";
import { recomputeShiftsAction } from "./actions";
import { LabelBadge } from "./LabelBadge";
import { cashierNamer, cashierNameStores } from "./names";
import { ThresholdPanel } from "./ThresholdPanel";
import "../crm/crm.css";
import "../_reports/reports.css";

export const metadata = { title: "Shift perlu dilihat · Servana Studio" };

const LABEL_FILTERS = { belum: "Belum dinilai", sudah: "Sudah dinilai", semua: "Semua" } as const;
type LabelFilter = keyof typeof LABEL_FILTERS;

export default async function ShiftAnomaliesPage({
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
  const labelFilter: LabelFilter = typeof query.label === "string" && query.label in LABEL_FILTERS ? (query.label as LabelFilter) : "belum";
  const [shifts, thresholds] = await Promise.all([
    listFlaggedShifts(db, {
      merchantId: scope.merchantId,
      storeIds: storesFor(scope, filter.storeId),
      from: filter.from,
      to: filter.to,
      labeled: labelFilter === "semua" ? undefined : labelFilter === "sudah",
      withCashierName: cashierNameStores(access, scope),
    }),
    thresholdPanel(db, scope.merchantId),
  ]);
  const base = `/admin/m/${slug}/anomalies`;
  const qs = new URLSearchParams({ from: filter.from, to: filter.to, ...(filter.storeId ? { store: filter.storeId } : {}), label: labelFilter });
  const canLabel = hasPermission(access, "staff.manage");
  const nameOf = cashierNamer(await cashierNumbers(db, scope.merchantId, shifts.map((s) => s.cashierId)));

  return (
    <div className="crm reports">
      <header className="crm-head crm-rise">
        <div>
          <h1>Shift perlu dilihat</h1>
          <p className="admin-muted">
            Shift yang sudah ditutup dengan angka yang berbeda dari biasanya: item dibatalkan, diskon manual, dan selisih kas.
            Pembandingnya kebiasaan kasir itu sendiri dan cabangnya dalam 28 hari sebelumnya. Ini bukan tuduhan: tanyakan dulu ke kasir, karena
            banyak alasannya wajar, seperti tamu rombongan yang mengubah pesanan.
            {scope.storeIds && " Hanya cabang yang Anda kelola."}
          </p>
        </div>
      </header>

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
          <label>
            Penilaian
            <select name="label" defaultValue={labelFilter}>
              {Object.entries(LABEL_FILTERS).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="reports-actions">
          <button type="submit" className="admin-button">
            Tampilkan
          </button>
        </div>
      </form>

      <p className="reports-note" aria-live="polite">
        {labelFilter === "semua"
          ? `${formatNumber(shifts.length)} shift perlu dilihat`
          : `${formatNumber(shifts.length)} shift ${LABEL_FILTERS[labelFilter].toLowerCase()}`}{" "}
        ·{" "}
        {shortDate(filter.from)} sampai {shortDate(filter.to)}
      </p>

      {shifts.length === 0 ? (
        <section className="crm-card crm-empty crm-rise" style={{ "--i": 2 } as CSSProperties}>
          <strong>{labelFilter === "semua" ? "Tidak ada shift yang perlu dilihat" : `Tidak ada shift yang ${LABEL_FILTERS[labelFilter].toLowerCase()}`}</strong>
          <span>
            {labelFilter === "semua"
              ? "Angka semua shift yang sudah ditutup di rentang ini masih dalam kisaran biasanya untuk kasir dan cabangnya."
              : "Pilih \"Semua\" untuk melihat shift yang sudah dan belum dinilai."}
          </span>
        </section>
      ) : (
        <ul className="anomaly-list" aria-label="Shift yang perlu dilihat">
          {shifts.map((s, i) => (
            <li key={s.shiftId} className="crm-card anomaly-card crm-rise" style={{ "--i": Math.min(i + 2, 12) } as CSSProperties}>
              <header>
                <div>
                  <h2>
                    <Link href={`${base}/${s.shiftId}?${qs}`}>Shift {nameOf(s)}</Link>
                  </h2>
                  <small>
                    {s.storeName} · {shortDate(s.businessDate)} · {s.reasons.length} tanda
                  </small>
                </div>
                <span className="reports-badges">
                  <span className="crm-status" data-tone="accent">
                    Skor {s.score}/100
                  </span>
                  <LabelBadge label={s.label} />
                </span>
              </header>
              <ul className="anomaly-reasons">
                {s.reasons.map((r) => (
                  <li key={r.signal}>{r.text}</li>
                ))}
              </ul>
              <Link className="anomaly-more" href={`${base}/${s.shiftId}?${qs}`} aria-label={`Lihat transaksi shift ${nameOf(s)}, ${shortDate(s.businessDate)}`}>
                Lihat transaksi →
              </Link>
            </li>
          ))}
        </ul>
      )}

      <ThresholdPanel
        slug={slug}
        panel={thresholds}
        canEdit={canLabel && scope.storeIds === null}
        lockedReason={canLabel && scope.storeIds !== null ? THRESHOLDS_LIMITED_MESSAGE : undefined}
      />

      <section className="crm-card crm-section anomaly-about crm-rise" style={{ "--i": 13 } as CSSProperties} aria-labelledby="anomaly-about">
        <h2 id="anomaly-about">Cara kerja tanda ini</h2>
        <ul>
          <li>Di bawah ambang peringatan tidak ada tanda. Satu item dibatalkan sesekali itu biasa; promo dan voucher pelanggan bukan diskon manual.</li>
          <li>Kasir baru dibandingkan dengan cabangnya, bukan ditandai karena belum punya riwayat. Cabang yang riwayatnya belum cukup hanya ditandai untuk jumlah besar.</li>
          <li>
            Penilaian &quot;Wajar&quot; tiga kali pada jenis yang sama membuat cabang itu baru ditandai lagi bila angkanya jauh lebih besar. Shift yang dinilai
            &quot;Perlu dicek&quot; tidak dipakai sebagai pembanding. Penilaian tidak mengubah apa pun pada akun kasir.
          </li>
          <li>Belum dihitung: laci kas dibuka tanpa penjualan dan uang yang dikembalikan kasir, karena Counter belum mencatat keduanya.</li>
          <li>Nama kasir hanya terlihat oleh pemilik dan manajer cabang itu, dan tidak dikirim lewat WhatsApp.</li>
        </ul>
        {canLabel && (
          <ActionForm action={recomputeShiftsAction.bind(null, slug)} className="anomaly-recompute" aria-label="Hitung ulang">
            <input type="hidden" name="from" value={filter.from} />
            <input type="hidden" name="to" value={filter.to} />
            <SubmitButton variant="quiet">Hitung ulang rentang ini</SubmitButton>
          </ActionForm>
        )}
      </section>
    </div>
  );
}

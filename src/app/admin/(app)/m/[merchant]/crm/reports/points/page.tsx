import type { Metadata } from "next";
import Link from "next/link";
import type { CSSProperties } from "react";
import { customerExportAllowed, requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { canSeeFullContact, fullContactAllowed } from "@/app/admin/(app)/m/[merchant]/crm/_lib/contact";
import { ensureMerchantProgram, loadStoreNames } from "@/server/crm-bridge";
import { reportContact } from "@/server/crm/contact";
import { crmDb } from "@/server/crm/db";
import {
  LEDGER_KINDS,
  listPointLedger,
  parsePage,
  parsePointsFilters,
  pointsFilterParams,
  pointsSummary,
  wantsFullContact,
  wibDayStart,
  type LedgerKind,
  type PointsFilters,
} from "@/server/crm/member-report";
import { getDb } from "@/server/db/client";
import { loyaltyWords } from "@/server/crm/labels";
import { CountUp } from "../../_ui/CountUp";
import { ExportLink, ReportPager } from "../../_ui/ReportParts";
import { formatDate, formatDateTime, formatIdr, formatNumber, ledgerLabels } from "../../_ui/format";

/** "Riwayat stempel" for a stamp card, in the browser title too (PM CRM on #604). */
export async function generateMetadata({ params }: { params: Promise<{ merchant: string }> }): Promise<Metadata> {
  const { access } = await requireCrmAccess((await params).merchant);
  const { mode } = await ensureMerchantProgram(getDb(), access.merchantId);
  return { title: `${loyaltyWords(mode).history} · Servana Studio` };
}

const PAGE_SIZE = 25;

/** Colour of each kind in the ledger: points in are green, points out are amber or red. */
const KIND_TONES: Record<string, string> = { earn: "good", bonus: "good", restore: "accent", redeem: "warn", expire: "bad", adjust: "", reverse: "bad" };

const KIND_COLORS: Record<LedgerKind, string> = {
  earn: "var(--crm-good)",
  bonus: "var(--crm-good)",
  restore: "var(--crm-accent)",
  redeem: "var(--crm-warm)",
  expire: "var(--crm-bad)",
  adjust: "var(--crm-accent)",
  reverse: "var(--crm-bad)",
};

const signed = (points: number) => (points > 0 ? `+${formatNumber(points)}` : formatNumber(points));

export default async function PointsReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { merchant: slug } = await params;
  const query = await searchParams;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  const filters = parsePointsFilters(query);
  const page = parsePage(query);
  const mayShowContact = canSeeFullContact(access);
  // The file is the owner\'s alone (#550); the route refuses everyone else too.
  const mayExport = await customerExportAllowed(access);
  const fullContact = fullContactAllowed(access, wantsFullContact(query));
  const [summary, ledger, storeNames, program] = await Promise.all([
    pointsSummary(crm, access.merchantId, filters, storeScope),
    listPointLedger(crm, access.merchantId, filters, { scope: storeScope, page, pageSize: PAGE_SIZE }),
    loadStoreNames(getDb(), access.merchantId),
    // Not readProgram: the layout's row may not exist yet on a first visit (#575).
    ensureMerchantProgram(getDb(), access.merchantId),
  ]);
  // Stamp mode (#405) names the same ledger in stempel.
  const words = loyaltyWords(program?.mode ?? "points");
  const kindLabel = ledgerLabels(program?.mode ?? "points");

  const crmBase = `/admin/m/${slug}/crm`;
  const base = `${crmBase}/reports/points`;
  const href = (next: PointsFilters, nextPage = 1) => {
    const p = pointsFilterParams(next);
    if (fullContact) p.set("contact", "full");
    if (nextPage > 1) p.set("page", String(nextPage));
    return `${base}?${p.toString()}`;
  };
  const exportParams = pointsFilterParams(filters);
  exportParams.set("report", "points");
  if (fullContact) exportParams.set("contact", "full");
  // The member a profile link pointed at, named from the ledger when it has rows in the period.
  const pickedMember = filters.customerId ? ledger.items.find((r) => r.customerId === filters.customerId) : undefined;
  const period = `${formatDate(wibDayStart(filters.from))} – ${formatDate(wibDayStart(filters.to))}`;

  // A stamp has no rupiah value: "Nilai 1 poin" is a points setting (#557 QA S4).
  const stampMode = words.unit === "stempel";
  const outstandingValue = stampMode ? null : summary.outstandingValue === null ? "program poin belum diatur" : `senilai ${formatIdr(summary.outstandingValue)}`;
  const transactions = (kind: LedgerKind) => `${formatNumber(summary.byKind[kind].transactions)} transaksi`;
  const outstandingCard = {
    label: `${words.title} beredar`,
    value: summary.outstanding,
    note: `saat ini, ${outstandingValue ? `${outstandingValue} · ` : ""}${formatNumber(summary.membersWithPoints)} pelanggan`,
    color: "var(--crm-accent)",
  };
  // The cards count the same transactions as the list below: with a type chosen, only that type.
  const kpis = filters.kind
    ? [
        outstandingCard,
        {
          label: kindLabel[filters.kind],
          // Signed, as the ledger shows it: redeem, expire and reverse take points away.
          value: summary.byKind[filters.kind].points,
          note: `${transactions(filters.kind)} dalam periode`,
          color: KIND_COLORS[filters.kind],
        },
      ]
    : [
        outstandingCard,
        { label: "Diberikan", value: summary.earned, note: "dari pesanan dan bonus", color: "var(--crm-good)" },
        { label: "Ditukar", value: summary.redeemed, note: "setelah dikurangi yang dikembalikan", color: "var(--crm-warm)" },
        { label: "Hangus", value: summary.expired, note: `lewat masa berlaku · ${transactions("expire")}`, color: "var(--crm-bad)" },
      ];

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>{words.history}</h1>
          <p className="admin-muted">
            {period}.{" "}
            {filters.kind
              ? `Hanya jenis "${kindLabel[filters.kind]}": kartu jenis dan daftar di bawah memakai filter ini. ${words.title} beredar tetap saldo semua pelanggan yang cocok saat ini, apa pun jenisnya.`
              : `Penyesuaian staf ${signed(summary.adjusted)} ${words.unit}, ditarik karena batal atau refund ${formatNumber(summary.reversed)} ${words.unit}.`}
            {storeScope && " Hanya pelanggan yang pernah memesan di cabang yang Anda kelola."}
          </p>
        </div>
        {mayExport && <ExportLink href={`${crmBase}/reports/export?${exportParams.toString()}`} total={ledger.total} />}
      </header>


      <div className="crm-grid crm-kpis">
        {kpis.map((kpi, i) => (
          <article key={kpi.label} className="crm-card crm-kpi crm-rise" style={{ "--i": i + 1, "--kpi-color": kpi.color } as CSSProperties}>
            <span className="crm-kpi-label">{kpi.label}</span>
            <span className="crm-kpi-value">
              <CountUp value={kpi.value} format="number" />
            </span>
            <span className="crm-kpi-note">{kpi.note}</span>
          </article>
        ))}
      </div>

      {/* Keyed by the filters, so the fields follow a member link instead of keeping old values. */}
      <form key={href(filters)} className="crm-card crm-report-filters crm-section crm-rise" style={{ "--i": 5 } as CSSProperties} action={base} aria-label="Filter laporan poin">
        <div className="crm-toolbar">
          <label>
            Dari
            <input type="date" name="from" defaultValue={filters.from} required />
          </label>
          <label>
            Sampai
            <input type="date" name="to" defaultValue={filters.to} required />
          </label>
          <label>
            Jenis
            <select name="kind" defaultValue={filters.kind ?? ""}>
              <option value="">Semua jenis</option>
              {LEDGER_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kindLabel[kind]}
                </option>
              ))}
            </select>
          </label>
          <label className="crm-search">
            Pelanggan
            <input type="search" name="q" defaultValue={filters.search ?? ""} placeholder="Nama, nomor HP, atau email" maxLength={80} />
          </label>
          {filters.customerId && <input type="hidden" name="member" value={filters.customerId} />}
        </div>
        <div className="crm-report-actions">
          <button type="submit" className="admin-button">
            Terapkan
          </button>
          {filters.customerId && <span className="admin-muted">Hanya {pickedMember?.name ?? "satu pelanggan"}.</span>}
          {filters.customerId && (
            <Link href={href({ ...filters, customerId: undefined })}>
              Tampilkan semua pelanggan
            </Link>
          )}
          {mayShowContact && (
            <label className="crm-check">
              <input type="checkbox" name="contact" value="full" defaultChecked={fullContact} />
              Tampilkan kontak lengkap
            </label>
          )}
        </div>
      </form>

      <section className="crm-card crm-rise" style={{ "--i": 6, padding: "6px 8px" } as CSSProperties} aria-label={`Transaksi ${words.unit}`}>
        <header style={{ padding: "10px 10px 0" }}>
          <h2>Transaksi {words.unit}</h2>
          <span className="admin-muted">{formatNumber(ledger.total)} transaksi, terbaru di atas</span>
        </header>
        {ledger.items.length === 0 ? (
          <div className="crm-empty">
            <strong>Tidak ada transaksi {words.unit}</strong>
            <span>Coba periode yang lebih panjang, atau pilih semua jenis.</span>
          </div>
        ) : (
          <div className="crm-table-scroll">
            <table className="crm-table">
              <thead>
                <tr>
                  <th scope="col">Waktu</th>
                  <th scope="col">Pelanggan</th>
                  <th scope="col">Jenis</th>
                  <th scope="col" className="crm-num">
                    {words.title}
                  </th>
                  <th scope="col" className="crm-hide-sm">
                    Pesanan
                  </th>
                  <th scope="col" className="crm-hide-sm">
                    Catatan
                  </th>
                </tr>
              </thead>
              <tbody>
                {ledger.items.map((r, i) => (
                  <tr key={r.id} className="crm-rise" style={{ "--i": Math.min(i, 12) } as CSSProperties}>
                    <td className="crm-nowrap">{formatDateTime(r.createdAt)}</td>
                    <td>
                      <Link href={href({ ...filters, customerId: r.customerId })} className="crm-person" title="Hanya transaksi pelanggan ini">
                        <span>
                          <strong>{r.name ?? "Tanpa nama"}</strong>
                          <small className="crm-nowrap">{reportContact(r.phone, r.email, fullContact)}</small>
                        </span>
                      </Link>
                    </td>
                    <td>
                      <span className="crm-status" data-tone={KIND_TONES[r.kind] || undefined}>
                        {kindLabel[r.kind] ?? r.kind}
                      </span>
                    </td>
                    <td className={`crm-num ${r.points > 0 ? "crm-plus" : r.points < 0 ? "crm-minus" : ""}`}>{signed(r.points)}</td>
                    <td className="crm-hide-sm">
                      {r.orderNo ? (
                        <>
                          {r.orderNo}
                          {r.storeId && <small className="admin-muted"> · {storeNames.get(r.storeId) ?? ""}</small>}
                        </>
                      ) : (
                        <span className="admin-muted">-</span>
                      )}
                    </td>
                    <td className="crm-hide-sm">{r.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ReportPager page={ledger.page} total={ledger.total} pageSize={ledger.pageSize} link={(p) => href(filters, p)} />
    </>
  );
}

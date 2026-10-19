import Link from "next/link";
import type { CSSProperties } from "react";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { crmDb } from "@/server/crm/db";
import { recommendationPerformance } from "@/server/crm/recommendations";
import { crmOverview } from "@/server/crm/reports";
import { DailyChart, Meters, StackBar } from "./_ui/Charts";
import { CountUp } from "./_ui/CountUp";
import { SOURCE_LABELS, formatIdr, formatNumber, formatPercent } from "./_ui/format";
import { loadReadyCards } from "./_lib/suggestions";
import { ReadySuggestions } from "./_ui/ReadySuggestions";

export const metadata = { title: "Ringkasan pelanggan · Servana Studio" };

const PERIOD_DAYS = 30;
const RECO_LABELS: Record<string, string> = { rule: "Aturan Anda", habit: "Kebiasaan pelanggan", pairing: "Sering dibeli bareng", popular: "Paling laris" };

export default async function CrmOverviewPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  const now = new Date();
  const from = new Date(now.getTime() - PERIOD_DAYS * 86_400_000);
  const [overview, reco, ready] = await Promise.all([
    crmOverview(crm, access.merchantId, from, now, storeScope),
    recommendationPerformance(crm, access.merchantId, from, storeScope),
    loadReadyCards(slug, access, storeScope, now),
  ]);
  const base = `/admin/m/${slug}/crm`;

  const kpis = [
    { label: "Pelanggan terdaftar", value: overview.members, format: "number" as const, note: `+${formatNumber(overview.newMembers)} dalam ${PERIOD_DAYS} hari`, color: "var(--crm-accent)" },
    { label: "Pelanggan aktif", value: overview.activeMembers, format: "number" as const, note: "pesanan selesai 30 hari terakhir", color: "var(--crm-good)" },
    { label: "Datang lagi", value: overview.repeatRate, format: "percent" as const, note: "dari pelanggan yang pernah memesan", color: "var(--crm-warm)" },
    { label: "Belanja pelanggan terdaftar", value: overview.memberRevenue, format: "rupiah" as const, note: `${formatPercent(overview.memberRevenueShare)} dari semua omzet`, color: "var(--crm-accent)" },
    { label: "Rata-rata belanja", value: overview.averageMemberOrder, format: "rupiah" as const, note: "per pesanan selesai", color: "var(--crm-good)" },
    { label: "Poin beredar", value: overview.points.outstanding, format: "number" as const, note: overview.points.outstandingValue === null ? "program poin belum diatur" : `senilai ${formatIdr(overview.points.outstandingValue)}`, color: "var(--crm-warm)" },
  ];

  if (overview.members === 0) {
    return (
      <>
        <h1 className="crm-rise">Ringkasan pelanggan</h1>
        <section className="crm-card crm-empty crm-rise" style={{ "--i": 1 } as CSSProperties}>
          <strong>Belum ada pelanggan terdaftar</strong>
          <p>
            Tamu otomatis terdaftar saat mengisi nomor HP atau email ketika memesan, lewat QR, kiosk, atau kasir. Poin langsung terhitung
            begitu pesanan selesai.
          </p>
          <Link href={`${base}/program`} className="admin-button admin-button-link">
            Atur program poin
          </Link>
        </section>
      </>
    );
  }

  const shownTotal = reco.reduce((s, r) => s + r.shown, 0);

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Ringkasan pelanggan</h1>
          <p className="admin-muted">
            {PERIOD_DAYS} hari terakhir. Angka belanja dihitung dari pesanan yang selesai, setelah refund.
            {storeScope && " Hanya cabang yang Anda kelola: pelanggan yang pernah memesan di sana dan pesanan di cabang tersebut."}
          </p>
        </div>
        <Link href={`${base}/messages`} className="admin-button admin-button-link">
          Kirim promo
        </Link>
      </header>

      <ReadySuggestions slug={slug} data={ready} />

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

      <section className="crm-card crm-section crm-rise" style={{ "--i": 7 } as CSSProperties}>
        <header>
          <h2>Pesanan pelanggan terdaftar per hari</h2>
          <span className="admin-muted">{formatIdr(overview.memberRevenue)} dari pelanggan terdaftar</span>
        </header>
        <DailyChart data={overview.daily} />
      </section>

      <div className="crm-grid crm-two crm-section">
        <section className="crm-card crm-rise" style={{ "--i": 8 } as CSSProperties}>
          <header>
            <h2>Level pelanggan</h2>
            <Link href={`${base}/program`}>Atur level</Link>
          </header>
          <StackBar label="Pelanggan per level" parts={overview.tiers.map((t) => ({ label: t.name, value: t.members, color: t.color }))} />
        </section>

        <section className="crm-card crm-rise" style={{ "--i": 9 } as CSSProperties}>
          <header>
            <h2>Pesanan dari pelanggan terdaftar</h2>
            <span className="admin-muted">punya nomor HP atau email</span>
          </header>
          {overview.identification.length ? (
            <Meters
              rows={overview.identification.map((s) => ({
                label: SOURCE_LABELS[s.source] ?? s.source,
                value: s.orders ? s.identified / s.orders : 0,
                display: `${formatPercent(s.orders ? s.identified / s.orders : 0)} dari ${formatNumber(s.orders)}`,
              }))}
            />
          ) : (
            <p className="admin-muted">Belum ada pesanan dalam periode ini.</p>
          )}
        </section>

        <section className="crm-card crm-rise" style={{ "--i": 10 } as CSSProperties}>
          <header>
            <h2>Poin</h2>
            <span className="admin-muted">{PERIOD_DAYS} hari terakhir</span>
          </header>
          <dl className="crm-facts">
            <div>
              <dt>Diberikan</dt>
              <dd className="crm-plus">+{formatNumber(overview.points.earned)}</dd>
            </div>
            <div>
              <dt>Ditukar</dt>
              <dd>{formatNumber(overview.points.redeemed)}</dd>
            </div>
            <div>
              <dt>Hangus</dt>
              <dd className="crm-minus">{formatNumber(overview.points.expired)}</dd>
            </div>
          </dl>
        </section>

        <section className="crm-card crm-rise" style={{ "--i": 11 } as CSSProperties}>
          <header>
            <h2>Saran tambahan yang dibeli</h2>
            <Link href={`/admin/m/${slug}/saran-tambahan`}>Lihat</Link>
          </header>
          {shownTotal ? (
            <Meters
              rows={reco.map((r) => ({
                label: RECO_LABELS[r.source],
                value: r.purchaseRate,
                display: `${formatPercent(r.purchaseRate, 1)} · ${formatIdr(r.revenue)}`,
              }))}
            />
          ) : (
            <p className="admin-muted">Saran belum tampil ke tamu.</p>
          )}
        </section>
      </div>
    </>
  );
}

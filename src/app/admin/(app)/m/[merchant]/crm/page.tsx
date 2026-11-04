import Link from "next/link";
import type { CSSProperties } from "react";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { merchantTimeZones } from "@/server/crm-bridge";
import { crmDb } from "@/server/crm/db";
import { recommendationPerformance } from "@/server/crm/recommendations";
import { listCampaigns, senderModes } from "@/server/crm/messaging";
import { monthNumbers } from "@/server/crm/month-summary";
import { readSavedProgram } from "@/server/crm/program";
import { loyaltyWords } from "@/server/crm/labels";
import { ensureMerchantProgram } from "@/server/crm-bridge";
import { crmOverview } from "@/server/crm/reports";
import { DailyChart, Meters } from "./_ui/Charts";
import { waQuestionsThisMonth } from "@/server/whatsapp/inbound/settings";
import { CountUp } from "./_ui/CountUp";
import { SOURCE_LABELS, formatDate, formatIdr, formatNumber, formatPercent, levelsLine, monthCards, monthHeading } from "./_ui/format";
import { hasPermission } from "@/server/auth/policy";
import { loadReadyCards } from "./_lib/suggestions";
import { promoHref } from "./_lib/promo-links";
import { loadStarterCard } from "./_lib/starter";
import { PromoAsk } from "./_ui/PromoAsk";
import { SendAgain } from "./_ui/SendAgain";
import { campaignStatus } from "./_lib/campaign-status";
import { emailSendHours, promoGate } from "@/server/crm/wa-sender-state";
import { ReadySuggestions } from "./_ui/ReadySuggestions";
import { StarterPack } from "./_ui/StarterPack";

export const metadata = { title: "Ringkasan pelanggan · Servana Studio" };

const PERIOD_DAYS = 30;
const RECO_LABELS: Record<string, string> = { rule: "Aturan Anda", habit: "Kebiasaan pelanggan", pairing: "Sering dibeli bareng", popular: "Paling laris" };

export default async function CrmOverviewPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, storeScope } = await requireCrmAccess(slug);
  const crm = crmDb(getDb());
  const now = new Date();
  const from = new Date(now.getTime() - PERIOD_DAYS * 86_400_000);
  // The programme's mode names the badge and the cards: a stamp card says Stempel and has no levels
  // (#587 item 4, #588). Created in the business type's mode on a first visit, as Poin & hadiah does (#575).
  const { mode } = await ensureMerchantProgram(getDb(), access.merchantId);
  const words = loyaltyWords(mode);
  const stampMode = mode === "stamps";
  const [overview, reco, ready, month, program, starter, campaigns, questions] = await Promise.all([
    crmOverview(crm, access.merchantId, from, now, storeScope),
    recommendationPerformance(crm, access.merchantId, from, storeScope),
    loadReadyCards(slug, access, storeScope, now),
    monthNumbers(crm, access.merchantId, now, storeScope),
    readSavedProgram(crm, access.merchantId),
    loadStarterCard(access, storeScope),
    listCampaigns(crm, access.merchantId),
    // The questions guests asked over WhatsApp (ADR-091): a merchant-wide count, so not for staff limited to some stores.
    storeScope ? Promise.resolve(null) : waQuestionsThisMonth(getDb(), access.merchantId, now),
  ]);
  const base = `/admin/m/${slug}/crm`;
  // A promo reaches customers of every store, so staff limited to some stores cannot send one.
  const canSend = hasPermission(access, "crm.campaign") && !storeScope;
  // The program page needs crm.write; a read-only Manajer is not invited to it (#627).
  const canStartProgram = hasPermission(access, "crm.write") && !storeScope;
  const whatsAppOn = senderModes().whatsapp !== "off";
  const programOn = Boolean(program?.isActive);
  // "Promo terakhir · Kirim lagi" (#544 point 3): the newest promo that went out, two taps from Hari ini.
  const lastPromo = canSend ? (campaigns.find((c) => c.status === "sent") ?? null) : null;
  const zones = lastPromo ? await merchantTimeZones(getDb(), access.merchantId) : [];
  const lastPromoStatus = lastPromo ? campaignStatus(lastPromo, senderModes()[lastPromo.channel] !== "off", await promoGate(crm, new Date(), zones), emailSendHours(new Date(), zones)) : null;
  const cards = monthCards(month, mode);
  const levels = stampMode ? null : levelsLine(overview.tiers);
  const shownTotal = reco.reduce((s, r) => s + r.shown, 0);

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Ringkasan pelanggan</h1>
          {storeScope && <p className="admin-muted">Hanya cabang yang Anda kelola: pelanggan yang pernah memesan di sana dan pesanan di cabang tersebut.</p>}
        </div>
        {canSend && (
          <Link href={promoHref(base)} className="admin-button admin-button-link">
            Kirim promo
          </Link>
        )}
      </header>

      <section className="crm-card crm-status-line crm-rise" aria-label="Status" style={{ "--i": 1 } as CSSProperties}>
        <p>
          <span>
            {words.title}{" "}
            <span className="crm-status" data-tone={programOn ? "good" : "warn"}>
              {programOn ? "aktif" : program ? "dimatikan" : "belum dimulai"}
            </span>
          </span>
          <span>
            WhatsApp{" "}
            <span className="crm-status" data-tone={whatsAppOn ? "good" : "warn"}>
              {whatsAppOn ? "tersambung" : "belum tersambung"}
            </span>
          </span>
        </p>
        {questions !== null && <p className="admin-muted">Pertanyaan lewat WhatsApp bulan ini: {questions}</p>}
        {!whatsAppOn && (
          <p className="admin-muted">{words.title} tetap terkumpul, tetapi pesan dan voucher belum terkirim. Hubungi tim Servana untuk menyambungkan WhatsApp.</p>
        )}
      </section>

      {/* One tap from here (#544 point 5). Kept mounted once saved, so its "Batalkan" toast survives the refresh. */}
      <StarterPack slug={slug} card={starter} settingsHref={`${base}/program#aturan-poin`} />
      {!program && !starter && (
        <section className="crm-card crm-empty crm-rise" style={{ "--i": 2 } as CSSProperties}>
          <strong>Mulai program {words.unit}</strong>
          <p>
            Tamu otomatis terdaftar saat mengisi nomor HP atau email ketika memesan, lewat QR, kiosk, atau kasir. {words.title} terhitung begitu program
            dimulai dan pesanan selesai.
          </p>
          {canStartProgram && (
            <Link href={`${base}/program`} className="admin-button admin-button-link">
              Mulai program {words.unit}
            </Link>
          )}
        </section>
      )}

      {canSend && <PromoAsk crmBase={base} id="crm-ringkasan-ask" />}

      {lastPromo && (
        <section className="crm-card crm-last-promo crm-rise" aria-labelledby="crm-last-promo" style={{ "--i": 2 } as CSSProperties}>
          <span className="crm-ready-tag">Promo terakhir</span>
          <h2 id="crm-last-promo">{lastPromo.name}</h2>
          <p className="crm-summary-meta">
            <span>
              {formatNumber(lastPromo.counts.sent + lastPromo.counts.delivered + lastPromo.counts.read)} terkirim
              {lastPromo.startedAt && ` · ${formatDate(lastPromo.startedAt)}`}
            </span>
            <span className="crm-status" data-tone={lastPromoStatus!.tone}>
              {lastPromoStatus!.label}
            </span>
          </p>
          {lastPromoStatus!.detail && <p className="crm-status-detail">{lastPromoStatus!.detail}</p>}
          <div className="crm-last-promo-actions">
            <SendAgain slug={slug} campaignId={lastPromo.id} />
            <Link href={`${base}/messages`}>Lihat hasilnya</Link>
          </div>
        </section>
      )}

      <ReadySuggestions slug={slug} data={ready} />

      <section className="crm-section crm-rise" aria-labelledby="crm-month" style={{ "--i": 3 } as CSSProperties}>
        <h2 id="crm-month" className="crm-month-heading">
          {monthHeading(month.periods)}
        </h2>
        {overview.members === 0 ? (
          <p className="admin-muted">Belum ada pelanggan terdaftar. Angka muncul setelah tamu pertama mengisi nomor HP atau email.</p>
        ) : (
          <div className="crm-grid crm-kpis">
            {cards.map((card, i) => (
              <article key={card.key} className="crm-card crm-kpi crm-rise" style={{ "--i": i + 4, "--kpi-color": "var(--crm-accent)" } as CSSProperties}>
                <span className="crm-kpi-value">
                  <CountUp value={card.value} format={card.format} />
                </span>
                <span className="crm-kpi-label">{card.label}</span>
                <span className="crm-kpi-change" data-tone={card.tone}>
                  {card.change}
                </span>
                <span className="crm-kpi-note">{card.sentence}</span>
              </article>
            ))}
          </div>
        )}
        {levels && (
          <p className="crm-levels-line">
            {levels} <Link href={`${base}/program`}>{canStartProgram ? "Atur level" : "Lihat level"}</Link>
          </p>
        )}
      </section>

      {overview.members > 0 && (
        <details className="crm-details crm-section">
          <summary>Angka lainnya, {PERIOD_DAYS} hari terakhir</summary>
          <div className="crm-details-body">
            <p className="admin-muted">Angka belanja dihitung dari pesanan yang selesai, setelah refund.</p>
            <section className="crm-card crm-section">
              <header>
                <h2>Pesanan pelanggan terdaftar per hari</h2>
                <span className="admin-muted">{formatIdr(overview.memberRevenue)} dari pelanggan terdaftar</span>
              </header>
              <DailyChart data={overview.daily} />
            </section>

            <div className="crm-grid crm-two crm-section">
              <section className="crm-card">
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

              <section className="crm-card">
                <header>
                  <h2>{words.title}</h2>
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

              <section className="crm-card">
                <header>
                  <h2>Saran tambahan yang dibeli</h2>
                  <Link href={`/admin/m/${slug}/saran-tambahan`} className="crm-tap">
                    Lihat
                  </Link>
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
          </div>
        </details>
      )}
    </>
  );
}

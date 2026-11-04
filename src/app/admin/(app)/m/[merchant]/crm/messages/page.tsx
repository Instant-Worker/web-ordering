import Link from "next/link";
import { TabPages } from "../_ui/TabPages";
import { CampaignSendChoice } from "../_ui/CampaignSendChoice";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { plainGroupName } from "@/lib/crm/group-name";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { crmDb } from "@/server/crm/db";
import {
  AUTOMATION_TRIGGERS,
  TEMPLATE_VARIABLES,
  campaignReport,
  listAutomationMessages,
  listCampaigns,
  listTemplates,
  type CampaignReport,
  type CampaignSummary,
  senderModes,
  type Template,
} from "@/server/crm/messaging";
import { getCrmAssistant } from "@/server/ai/crm-assistant";
import { getBrand } from "@/server/brand/read";
import { emailBrandFrom, ensureMerchantProgram, loadOwnWhatsAppNumber, loadSenderNames, merchantTimeZones } from "@/server/crm-bridge";
import { emailBrandOrDefault, footerParts } from "@/server/crm/email-envelope";
import { SAMPLE_SITE, sampleReceiptDetail, sampleReceiptVars } from "@/server/crm/style-test";
import { otpText } from "@/server/crm/providers/openwa";
import { senderNameFor } from "@/server/crm/sender-names";
import { listStyleTexts } from "@/server/crm/styles";
import { CONSENT_TEMPLATE_TEXT, fillTemplate } from "@/lib/owner-summary/content";
import { formatDateId, rewardSentence, rewardSummary } from "@/lib/crm/reward-sentence";
import { aiAssistEnabled } from "@/server/telemetry/staff";
import { listSegments } from "@/server/crm/segments";
import { listVoucherPrograms } from "@/server/crm/vouchers";
import {
  cancelCampaignAction,
  draftTemplateAction,
  resetStyleTextAction,
  saveStyleTextAction,
  sendStyleTestAction,
  saveAutomationAction,
  saveCampaignAction,
  saveTemplateAction,
} from "../actions";
import { Meters } from "../_ui/Charts";
import { EmptyCard } from "../_ui/EmptyCard";
import { SendAgain } from "../_ui/SendAgain";
import { StyleTextEditor, type EditorSample, type SystemText } from "../_ui/StyleTextEditor";
import { AutomationSwitches } from "../_ui/AutomationSwitches";
import { WaRepliesSwitch } from "../_ui/WaRepliesSwitch";
import { waRepliesOn } from "@/server/whatsapp/inbound/settings";
import { AutomationMessages, CampaignChannels } from "../_ui/AutomationMessages";
import { emailPromoPaused } from "@/server/crm/email-pause";
import { POINTS_ONLY_TRIGGERS, listAutomationSwitches } from "@/server/crm/automation-switches";
import { CHANNEL_NAME, SHARED_NUMBER_NOTE, bothResultLine, campaignMeterRows, campaignStatus, type CampaignMeterKey, type PromoGate } from "../_lib/campaign-status";
import { emailSendHours, promoGate, type EmailHoursView } from "@/server/crm/wa-sender-state";
import { numberView } from "@/server/whatsapp/choose-sender";
import { TemplateEditor } from "../_ui/TemplateEditor";
import { formatDate, formatDateTime, formatIdr, formatNumber, formatPercent, accountPurposeLabel, liftSentence, refusedLine, subjectReplacedNotes } from "../_ui/format";
import { HOLDOUT_MIN_GROUP } from "@/lib/crm/promo-copy";

const STAMP_HIDDEN_TEXTS = /^auto\.(points_expiring|tier_upgraded)\./;
/** A stamp card has no points balance, levels or expiring points to fill in (#601 sweep). */
const STAMP_TEMPLATE_VARIABLES = TEMPLATE_VARIABLES.filter((v) => !["poin", "tier", "poin_hangus"].includes(v.key)).map((v) =>
  v.key === "berlaku_sampai" ? { ...v, label: "Voucher berlaku sampai" } : v,
);

export const metadata = { title: "Pesan · Servana Studio" };


/**
 * The owner's own template. The WhatsApp template id and variable order are not here: a technical
 * admin enters them in the platform's WhatsApp set-up (#400). Changing a WhatsApp text clears them.
 */
function TemplateForm({ slug, template, aiDraft, stamps }: { slug: string; template: Template | null; aiDraft: boolean; stamps: boolean }) {
  return (
    <ActionForm action={saveTemplateAction.bind(null, slug)} className="admin-form">
      {template && <input type="hidden" name="id" value={template.id} />}
      <div className="crm-fields">
        <label>
          <span>Nama isi pesan</span>
          <input name="name" defaultValue={template?.name ?? ""} maxLength={80} required />
        </label>
        <label>
          <span>Tujuan</span>
          <select name="purpose" defaultValue={template?.purpose ?? "marketing"}>
            <option value="marketing">Promo (butuh izin pelanggan)</option>
            <option value="transactional">{accountPurposeLabel(stamps)}</option>
          </select>
        </label>
      </div>
      <TemplateEditor
        variables={stamps ? STAMP_TEMPLATE_VARIABLES : TEMPLATE_VARIABLES}
        defaultBody={template?.body ?? "Halo {{nama}}, "}
        defaultChannel={template?.channel ?? "whatsapp"}
        defaultSubject={template?.subject ?? ""}
        defaultPurpose={template?.purpose ?? "marketing"}
        draftAction={aiDraft ? draftTemplateAction.bind(null, slug) : undefined}
      />
      <SubmitButton>{template ? "Simpan isi pesan" : "Buat isi pesan"}</SubmitButton>
    </ActionForm>
  );
}

function ReportView({ report }: { report: CampaignReport }) {
  // Nobody was held back (under 20 recipients, or measuring off): no comparison to show (#599).
  if (report.holdout.customers === 0) {
    return (
      <p className="crm-hint" style={{ marginTop: 12 }}>
        {formatNumber(report.treated.converted)} dari {formatNumber(report.treated.customers)} penerima datang lagi · {formatIdr(report.treated.revenue)}.
        Tanpa kelompok pembanding, jadi tambahan dari promo ini tidak diukur. Dihitung sampai {formatDate(report.windowEndsAt)}. Voucher dipakai{" "}
        {formatNumber(report.vouchersUsed)} dari {formatNumber(report.vouchersIssued)}.
        {report.cost > 0 && ` Biaya kirim ${formatIdr(report.cost)}.`}
      </p>
    );
  }
  return (
    <div className="crm-grid" style={{ marginTop: 12 }}>
      <div className="crm-compare">
        <div>
          <small className="admin-muted">Menerima pesan</small>
          <strong>{formatPercent(report.treated.conversionRate, 1)}</strong>
          <small className="admin-muted">
            {formatNumber(report.treated.converted)} dari {formatNumber(report.treated.customers)} datang lagi · {formatIdr(report.treated.revenue)}
          </small>
        </div>
        <div>
          <small className="admin-muted">Sengaja tidak dikirimi</small>
          <strong>{formatPercent(report.holdout.conversionRate, 1)}</strong>
          <small className="admin-muted">
            {formatNumber(report.holdout.converted)} dari {formatNumber(report.holdout.customers)} datang lagi
          </small>
        </div>
      </div>
      <p className="crm-hint">
        {liftSentence(report)}{" "}
        Dihitung sampai {formatDate(report.windowEndsAt)}. Voucher dipakai {formatNumber(report.vouchersUsed)} dari {formatNumber(report.vouchersIssued)}.
        {report.cost > 0 && ` Biaya kirim ${formatIdr(report.cost)}.`}
      </p>
    </div>
  );
}

const METER_COLOR: Record<CampaignMeterKey, string> = {
  queued: "var(--crm-warn)",
  sent: "var(--crm-accent)",
  delivered: "var(--crm-good)",
  read: "var(--crm-good)",
  failed: "var(--crm-bad)",
  refused: "var(--crm-muted)",
  expired: "var(--crm-muted)",
  capped: "var(--crm-muted)",
  unconfirmed: "var(--crm-muted)",
  holdout: "var(--crm-warm)",
};

/** `showResults` is false for staff limited to some stores: a campaign's numbers cover every store. */
function CampaignRow({
  slug,
  campaign,
  report,
  canSend,
  showResults,
  senderReady,
  gate,
  emailHours,
  via,
  index,
}: {
  slug: string;
  campaign: CampaignSummary;
  report: CampaignReport | null;
  canSend: boolean;
  showResults: boolean;
  /** Whether the promo's own channel has a sender. */
  senderReady: boolean;
  gate: PromoGate | null;
  emailHours: EmailHoursView;
  via: "merchant" | "shared" | null;
  index: number;
}) {
  const c = campaign.counts;
  const reached = c.sent + c.delivered + c.read;
  const status = campaignStatus(campaign, senderReady, gate, emailHours, via);
  return (
    <details className="crm-details crm-rise" style={{ "--i": index } as CSSProperties}>
      <summary>
        <span className="crm-summary-main">
          <strong>{campaign.name}</strong>
          <span className="crm-summary-meta">
            {plainGroupName(campaign.segmentName)} · {campaign.templateName} · <CampaignChannels channel={campaign.channel} both={campaign.both} />
            {campaign.scheduledAt && ` · ${formatDateTime(campaign.scheduledAt)}`}
          </span>
        </span>
        <span className="crm-summary-meta">
          {showResults && campaign.status !== "draft" && <span>{campaign.both ? bothResultLine(campaign.byChannel) : `${formatNumber(reached)} terkirim`}</span>}
          <span className={`crm-status${campaign.status === "sending" ? " crm-live" : ""}`} data-tone={status.tone}>
            {status.label}
          </span>
        </span>
      </summary>
      <div className="crm-details-body">
        {status.detail && (
          <p className="crm-status-detail" role="status">
            {status.detail}
          </p>
        )}
        {!showResults && campaign.status !== "draft" && (
          <p className="admin-muted">Hasil promo mencakup pelanggan semua cabang, jadi hanya tampil untuk akun yang mengelola semua cabang.</p>
        )}
        {showResults && campaign.status !== "draft" && !campaign.both && (
          <Meters rows={campaignMeterRows(campaign.channel, c).map((row) => ({ label: row.label, value: row.value, display: formatNumber(row.value), color: METER_COLOR[row.key] }))} />
        )}
        {/* "WhatsApp dan email": each channel's own result and what it skipped and why, then the comparison group once (#540, ADR-088). */}
        {showResults && campaign.status !== "draft" && campaign.both && (
          <>
            {(["whatsapp", "email"] as const).map((channel) => (
              <section key={channel} aria-label={`Hasil ${CHANNEL_NAME[channel]}`}>
                <h4>{CHANNEL_NAME[channel]}</h4>
                <Meters
                  rows={campaignMeterRows(channel, campaign.byChannel[channel].counts)
                    .filter((row) => row.key !== "holdout")
                    .map((row) => ({ label: row.label, value: row.value, display: formatNumber(row.value), color: METER_COLOR[row.key] }))}
                />
                {refusedLine(campaign.byChannel[channel].refusedBy) && <p className="admin-muted">{refusedLine(campaign.byChannel[channel].refusedBy)}</p>}
              </section>
            ))}
            {c.holdout > 0 && <p className="admin-muted">Sengaja tidak dikirimi (kedua kanal): {formatNumber(c.holdout)} orang.</p>}
          </>
        )}
        {showResults && campaign.status !== "draft" && !campaign.both && refusedLine(campaign.refusedBy) && <p className="admin-muted">{refusedLine(campaign.refusedBy)}</p>}
        {showResults && campaign.status !== "draft" && subjectReplacedNotes(campaign.subjectReplaced).map((note) => <p key={note} className="admin-muted">{note}</p>)}
        {showResults && campaign.status !== "draft" && (campaign.channel === "email" || campaign.both) && <p className="admin-muted">Email tidak mencatat siapa yang membuka pesan.</p>}
        {/* Test copies are not guests: kept out of every number above and said apart (ADR-079). */}
        {campaign.testAddressesSent > 0 && <p className="admin-muted">Salinan uji terkirim ke {formatNumber(campaign.testAddressesSent)} alamat uji</p>}
        {showResults && report && campaign.startedAt && <ReportView report={report} />}
        <p className="admin-muted">
          {campaign.holdoutPercent > 0 && (!campaign.startedAt || c.holdout > 0)
            ? `Ukur hasilnya ${campaign.holdoutPercent}%`
            : campaign.holdoutPercent > 0
              ? `Tidak diukur: di bawah ${HOLDOUT_MIN_GROUP} penerima, semua dikirimi`
              : "Tidak diukur"}{" "}
          · hitung yang kembali dalam {campaign.attributionDays} hari · dibuat {formatDate(campaign.createdAt)}
        </p>
        {/* A sent promo can still be cancelled while some of its messages wait unclaimed (cancelCampaign). */}
        {canSend && (["draft", "scheduled", "sending"].includes(campaign.status) || (campaign.status === "sent" && c.unclaimed > 0)) && (
          <ActionForm action={cancelCampaignAction.bind(null, slug)} confirm={`Batalkan promo "${campaign.name}"?`} announceSaved={false}>
            <input type="hidden" name="id" value={campaign.id} />
            <SubmitButton variant="danger">Batalkan promo</SubmitButton>
          </ActionForm>
        )}
        {/* An email promo is sent again by email (#605, ADR-082). */}
        {canSend && campaign.status === "sent" && <SendAgain slug={slug} campaignId={campaign.id} />}
      </div>
    </details>
  );
}

/**
 * What the text editor's preview fills in (#539): a sample guest, this merchant's sender name and
 * brand, and a sample voucher. Labelled "contoh data" on screen.
 */
function editorSample(sender: string, slug: string, now: Date): EditorSample {
  const expiresAt = new Date(now.getTime() + 7 * 86_400_000);
  const code = "K7PQ-3XMA";
  const program = { name: "", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 50_000 };
  const until = formatDateId(expiresAt);
  const identity = { senderName: sender, address: null, contact: null };
  const receiptVars = sampleReceiptVars(slug, process.env);
  return {
    values: { nama: "Rani", cabang: sender, kode_voucher: code, nilai_voucher: formatIdr(10_000), berlaku_sampai: until, poin_hangus: "120", poin: "1.250", tier: "Silver", ...receiptVars },
    receipt: sampleReceiptDetail(receiptVars, sender),
    rewardWhatsApp: rewardSentence(program, { code, expiresAt }, { bold: true }),
    rewardEmail: rewardSentence(program, { code, expiresAt }),
    code,
    summary: rewardSummary(program, { code, expiresAt })!,
    orderUrl: `${SAMPLE_SITE}/pesan`,
    place: null,
    // The footer a sent email has (footerParts), so the preview says what the customer will read.
    footer: footerParts({ purpose: "marketing", identity, unsubscribe: { oneClick: `${SAMPLE_SITE}/berhenti`, page: `${SAMPLE_SITE}/berhenti` } }),
    // Automatic messages are not promos: the reason #535 gives them, and no unsubscribe link.
    accountFooter: footerParts({ purpose: "transactional", identity, unsubscribe: null }),
  };
}

function systemTexts(sender: string): SystemText[] {
  return [
    {
      id: "otp",
      label: "Kode verifikasi",
      body: otpText("482913", sender),
      note: 'Kalimat peringatan "jangan berikan kode ke siapa pun" melindungi tamu dari penipuan, jadi teks ini sama untuk semua merchant. Hanya nama pengirimnya yang berbeda.',
    },
    {
      id: "summary",
      label: "Ringkasan harian",
      body: "Baris-barisnya dibuat dari angka hari itu: penjualan bersih, pembatalan, shift kasir, stok, dan saran.",
      note: "Isinya dibuat oleh aturan ringkasan harian dan dikirim ke pemilik, bukan ke tamu.",
    },
    {
      id: "consent",
      label: "Izin ringkasan harian",
      body: fillTemplate(CONSENT_TEMPLATE_TEXT, ["Rani", sender, "(link)"]),
      note: "Teks ini meminta izin penerima ringkasan harian, jadi sama untuk semua merchant.",
    },
  ];
}

export default async function MessagesPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const session = await requireCrmAccess(slug);
  const { access, storeScope } = session;
  const crm = crmDb(getDb());
  const merchantId = access.merchantId;
  const numbers = await numberView(getDb(), merchantId, new Date(), process.env);
  const [templates, campaigns, switches, segments, programs, [gate, emailHours], emailPause, autoMessages, repliesOn] = await Promise.all([
    listTemplates(crm, merchantId),
    listCampaigns(crm, merchantId),
    listAutomationSwitches(crm, merchantId),
    listSegments(crm, merchantId),
    listVoucherPrograms(crm, merchantId, storeScope),
    // Where the WhatsApp number stands, so a promo held by the guards says why (ADR-071).
    // In the branches' own time, as the dispatcher sends (Hermes on #576).
    merchantTimeZones(getDb(), merchantId).then(async (zones) => [await promoGate(crm, new Date(), zones, process.env, numbers.senderKey), emailSendHours(new Date(), zones)] as const),
    // Automatic emails wait with the merchant's email promos (#678, ADR-084); Pesan otomatis says so.
    emailPromoPaused(crm, merchantId, new Date()),
    // Customers of every store, so staff limited to some stores do not see who got what.
    storeScope ? [] : listAutomationMessages(crm, merchantId),
    waRepliesOn(getDb(), merchantId),
  ]);
  const reports = new Map(
    storeScope
      ? []
      : await Promise.all(campaigns.filter((c) => c.startedAt).map(async (c) => [c.id, await campaignReport(crm, merchantId, c.id)] as const)),
  );
  // Templates, campaigns and automations reach customers of every store, so staff limited to some
  // stores only view them.
  const canSend = hasPermission(access, "crm.campaign") && !storeScope;
  const personal = programs.filter((p) => p.isActive && !p.sharedCode);
  const marketing = templates.filter((t) => t.purpose === "marketing");
  const modes = senderModes();
  const offChannels = (["whatsapp", "email"] as const).filter((channel) => modes[channel] === "off");
  const fakeChannels = (["whatsapp", "email"] as const).filter((channel) => modes[channel] === "fake");
  const channelNames = (list: readonly ("whatsapp" | "email")[]) => list.map((c) => (c === "whatsapp" ? "WhatsApp" : "email")).join(" dan ");
  const aiDraft = canSend && getCrmAssistant() !== null && (await aiAssistEnabled(session));
  const [allStyleTexts, brandRow, senderNames, crmProgram] = await Promise.all([
    listStyleTexts(crm, merchantId),
    getBrand(getDb(), merchantId),
    loadSenderNames(getDb(), merchantId),
    ensureMerchantProgram(getDb(), merchantId),
  ]);
  // A stamp card has no points to expire and no levels: their texts are not offered (#599, as the switches).
  const styleTexts = crmProgram.mode === "stamps" ? allStyleTexts.filter((t) => !STAMP_HIDDEN_TEXTS.test(t.key)) : allStyleTexts;
  const sender = senderNameFor(senderNames, null);
  // Where "Kirim tes" sends a WhatsApp: the person's own number that agreed to the daily summary (#259).
  const ownWhatsApp = canSend ? await loadOwnWhatsAppNumber(getDb(), merchantId, access.membershipId) : null;
  // The brand the sent HTML email wears (#539): the same helpers as dispatch, so the preview matches it.
  const emailBrand = emailBrandOrDefault(emailBrandFrom(brandRow), sender);

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Kirim pesan</h1>
          <p className="admin-muted">Promo hanya dikirim ke pelanggan yang setuju menerima. Sebagian kecil sengaja tidak dikirimi, supaya hasilnya bisa dibandingkan.</p>
          {storeScope && (
            <p className="admin-muted">Akun Anda hanya mengelola cabang tertentu. Pesan dikirim ke pelanggan semua cabang, jadi isi pesan, promo, dan pesan otomatis hanya bisa dilihat.</p>
          )}
          <TabPages crmBase={`/admin/m/${slug}/crm`} tabHref={`/admin/m/${slug}/crm/messages`} />
        </div>
      </header>

      {offChannels.length > 0 && (
        <p className="crm-hint crm-rise" style={{ "--i": 1, marginBottom: 12 } as CSSProperties}>
          Pengirim {channelNames(offChannels)} belum tersambung. Pesannya disiapkan dan menunggu dikirim sampai penyedia dipasang.
        </p>
      )}
      {fakeChannels.length > 0 && (
        <p className="crm-hint crm-rise" style={{ "--i": 1, marginBottom: 12 } as CSSProperties}>
          Mode uji untuk {channelNames(fakeChannels)}: pesan ditandai terkirim tanpa benar-benar dikirim.
        </p>
      )}

      <section className="crm-section crm-rise" style={{ "--i": 2, marginTop: 0 } as CSSProperties}>
        <header className="crm-head">
          <h2 style={{ margin: 0 }}>{canSend ? "Kirim promo" : "Promo"}</h2>
        </header>
        {!canSend && (
          <p className="crm-hint" style={{ margin: "0 0 10px" }}>
            Halaman ini hanya untuk dibaca. Mengirim promo butuh izin dari owner.
          </p>
        )}
        {canSend && (
          <p style={{ margin: "0 0 10px" }}>
            <Link href={`/admin/m/${slug}/crm/messages/promo`} className="admin-button admin-button-link">
              Kirim promo
            </Link>{" "}
            <span className="admin-muted">Pilih penerima, hadiah, dan gaya pesan di satu layar.</span>
          </p>
        )}
        {canSend && (
          <details className="crm-details" style={{ marginBottom: 10 }}>
            <summary>Kirim ke kelompok yang Anda buat sendiri</summary>
            <div className="crm-details-body">
              {segments.length === 0 || marketing.length === 0 ? (
                <p className="admin-muted">Buat dulu {segments.length === 0 ? "kelompok pelanggan" : ""}{segments.length === 0 && marketing.length === 0 ? " dan " : ""}{marketing.length === 0 ? "isi pesan promo" : ""}.</p>
              ) : (
                <ActionForm action={saveCampaignAction.bind(null, slug)} className="admin-form" resetOnSave>
                  <div className="crm-fields">
                    <label>
                      <span>Nama promo</span>
                      <input name="name" maxLength={80} required placeholder="Contoh: Promo gajian Oktober" />
                    </label>
                    <label>
                      <span>Penerima</span>
                      <select name="segmentId" required>
                        {segments.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({formatNumber(s.memberCount)})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Sertakan voucher</span>
                      <select name="voucherProgramId" defaultValue="">
                        <option value="">Tanpa voucher</option>
                        {personal.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {/* No "Ukur hasilnya" or attribution fields (QA of #559, #400 plan): the server keeps 10% back
                        and counts returns over 7 days, as the one-screen promo does. */}
                  </div>
                  <CampaignSendChoice templates={marketing.map((t) => ({ id: t.id, name: t.name, channel: t.channel }))} offChannels={offChannels} />
                  <SubmitButton>Simpan promo</SubmitButton>
                </ActionForm>
              )}
            </div>
          </details>
        )}
        {numbers.fellBack && <p className="crm-hint">{SHARED_NUMBER_NOTE}</p>}
        {campaigns.length === 0 ? (
          <EmptyCard
            title="Belum ada promo"
            invite="Kirim promo ke satu kelompok pelanggan, lalu lihat berapa yang datang lagi dibanding yang sengaja tidak dikirimi."
            canAct={canSend}
          />
        ) : (
          campaigns.map((c, i) => <CampaignRow key={c.id} slug={slug} campaign={c} report={reports.get(c.id) ?? null} canSend={canSend} showResults={!storeScope} senderReady={c.both ? modes.whatsapp !== "off" || modes.email !== "off" : modes[c.channel] !== "off"} gate={gate} emailHours={emailHours} via={numbers.via} index={i} />)
        )}
      </section>

      <section id="pesan-otomatis" className="crm-section crm-rise" style={{ "--i": 3 } as CSSProperties}>
        <header className="crm-head">
          <h2 style={{ margin: 0 }}>Pesan otomatis</h2>
          <span className="admin-muted">Terkirim sendiri saat terjadi, satu kali per kejadian.</span>
        </header>
        <AutomationSwitches slug={slug} switches={switches} canSend={canSend} offChannels={offChannels} emailPaused={emailPause !== null} />
        <WaRepliesSwitch slug={slug} on={repliesOn} canEdit={canSend} />
        {!storeScope && (
          <>
            <h3 className="crm-texts-own">Pesan terkirim terakhir</h3>
            <AutomationMessages messages={autoMessages} />
          </>
        )}
        {canSend && templates.length > 0 && (
          <details className="crm-details crm-new" style={{ marginTop: 10 }}>
            <summary>+ Pesan otomatis baru</summary>
            <div className="crm-details-body">
              <ActionForm action={saveAutomationAction.bind(null, slug)} className="admin-form" resetOnSave>
                <div className="crm-fields">
                  <label>
                    <span>Nama</span>
                    <input name="name" maxLength={80} required placeholder="Contoh: Ucapan ulang tahun" />
                  </label>
                  <label>
                    <span>Dikirim saat</span>
                    <select name="trigger">
                      {/* A stamp card has no points to expire and no levels (#601 sweep). */}
                      {AUTOMATION_TRIGGERS.filter((t) => crmProgram.mode !== "stamps" || !POINTS_ONLY_TRIGGERS.has(t.key)).map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.name} · {t.description}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>
                      Hari <small>{crmProgram.mode === "stamps" ? "untuk lama tidak datang" : "untuk lama tidak datang / poin hangus"}</small>
                    </span>
                    <input name="days" inputMode="numeric" defaultValue={30} />
                  </label>
                  <label>
                    <span>Isi pesan</span>
                    <select name="templateId" required>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Sertakan voucher</span>
                    <select name="voucherProgramId" defaultValue="">
                      <option value="">Tanpa voucher</option>
                      {personal.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Jangan kirim lagi sebelum (hari)</span>
                    <input name="cooldownDays" inputMode="numeric" defaultValue={30} />
                  </label>
                </div>
                <label className="admin-check">
                  <input type="checkbox" name="isActive" defaultChecked /> Langsung aktif
                </label>
                <SubmitButton>Buat pesan otomatis</SubmitButton>
              </ActionForm>
            </div>
          </details>
        )}
      </section>

      <section className="crm-section crm-rise" style={{ "--i": 4 } as CSSProperties}>
        <header className="crm-head">
          <h2 style={{ margin: 0 }}>Isi pesan</h2>
          <span className="admin-muted">Teks promo dan pesan otomatis per gaya. Data dalam kurung kurawal diisi otomatis per pelanggan.</span>
        </header>
        <StyleTextEditor
          texts={styleTexts}
          systemTexts={systemTexts(sender)}
          canEdit={canSend}
          brand={emailBrand}
          sample={editorSample(sender, slug, new Date())}
          save={saveStyleTextAction.bind(null, slug)}
          reset={resetStyleTextAction.bind(null, slug)}
          draftKey={`crm-texts:${slug}`}
          offChannels={offChannels}
          sendTest={canSend ? sendStyleTestAction.bind(null, slug) : undefined}
          testTargets={{ email: session.user.email, whatsapp: ownWhatsApp }}
        />
        <h3 className="crm-texts-own">Isi pesan buatan sendiri</h3>
        {canSend && (
          <details className="crm-details crm-new">
            <summary>+ Isi pesan baru</summary>
            <div className="crm-details-body">
              <TemplateForm slug={slug} template={null} aiDraft={aiDraft} stamps={crmProgram.mode === "stamps"} />
            </div>
          </details>
        )}
        {templates.map((t) => (
          <details key={t.id} className="crm-details">
            <summary>
              <span className="crm-summary-main">
                <strong>{t.name}</strong>
                <span className="crm-summary-meta">
                  {t.channel === "whatsapp" ? "WhatsApp" : "Email"} · {t.purpose === "marketing" ? "Promo" : "Info akun"}
                </span>
              </span>
            </summary>
            <div className="crm-details-body">{canSend ? <TemplateForm slug={slug} template={t} aiDraft={aiDraft} stamps={crmProgram.mode === "stamps"} /> : <p className="crm-template-preview">{t.body}</p>}</div>
          </details>
        ))}
      </section>
    </>
  );
}

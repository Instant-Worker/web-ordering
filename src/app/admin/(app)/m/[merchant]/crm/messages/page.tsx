import Link from "next/link";
import type { CSSProperties } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireCrmAccess } from "@/app/admin/(app)/m/[merchant]/crm/_lib/access";
import { getDb } from "@/server/db/client";
import { crmDb } from "@/server/crm/db";
import {
  AUTOMATION_TRIGGERS,
  TEMPLATE_VARIABLES,
  campaignReport,
  listAutomations,
  listCampaigns,
  listTemplates,
  type CampaignReport,
  type CampaignSummary,
  senderModes,
  whatsAppProvider,
  type Template,
} from "@/server/crm/messaging";
import { getCrmAssistant } from "@/server/ai/crm-assistant";
import { getBrand } from "@/server/brand/read";
import { loadSenderNames } from "@/server/crm-bridge";
import { otpText } from "@/server/crm/providers/openwa";
import { senderNameFor } from "@/server/crm/sender-names";
import { listStyleTexts } from "@/server/crm/styles";
import { CONSENT_TEMPLATE_TEXT, fillTemplate } from "@/lib/owner-summary/content";
import { formatDateId, rewardSentence } from "@/lib/crm/reward-sentence";
import type { EmailBrand } from "@/lib/crm/email-html";
import { aiAssistEnabled } from "@/server/telemetry/staff";
import { listSegments } from "@/server/crm/segments";
import { listVoucherPrograms } from "@/server/crm/vouchers";
import {
  cancelCampaignAction,
  draftTemplateAction,
  resetStyleTextAction,
  saveStyleTextAction,
  saveAutomationAction,
  saveCampaignAction,
  saveTemplateAction,
  toggleAutomationAction,
} from "../actions";
import { Meters } from "../_ui/Charts";
import { SendAgain } from "../_ui/SendAgain";
import { StyleTextEditor, type EditorSample, type SystemText } from "../_ui/StyleTextEditor";
import { TemplateEditor } from "../_ui/TemplateEditor";
import { formatDate, formatDateTime, formatIdr, formatNumber, formatPercent } from "../_ui/format";

export const metadata = { title: "Pesan · Servana Studio" };

const CAMPAIGN_STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "Draf", tone: "" },
  scheduled: { label: "Terjadwal", tone: "warn" },
  sending: { label: "Mengirim", tone: "accent" },
  sent: { label: "Terkirim", tone: "good" },
  cancelled: { label: "Dibatalkan", tone: "bad" },
};

/**
 * The owner's own template. The WhatsApp template id and variable order are not here: a technical
 * admin enters them in the platform's WhatsApp set-up (#400). Changing a WhatsApp text clears them.
 */
function TemplateForm({ slug, template, aiDraft }: { slug: string; template: Template | null; aiDraft: boolean }) {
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
            <option value="transactional">Info akun (poin, level, terima kasih)</option>
          </select>
        </label>
      </div>
      <TemplateEditor
        variables={TEMPLATE_VARIABLES}
        defaultBody={template?.body ?? "Halo {{nama}}, "}
        defaultChannel={template?.channel ?? "whatsapp"}
        defaultSubject={template?.subject ?? ""}
        draftAction={aiDraft ? draftTemplateAction.bind(null, slug) : undefined}
      />
      {template?.channel === "whatsapp" && template.providerTemplateName && (
        <p className="admin-muted">Isi yang diubah perlu disetujui WhatsApp lagi. Sampai admin memasangnya, pesan dengan isi ini menunggu.</p>
      )}
      <SubmitButton>{template ? "Simpan isi pesan" : "Buat isi pesan"}</SubmitButton>
    </ActionForm>
  );
}

function ReportView({ report }: { report: CampaignReport }) {
  const lift = report.liftPoints;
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
        {lift === null
          ? "Selisih dengan yang tidak dikirimi muncul setelah kedua kelompok punya anggota."
          : lift > 0
            ? `Promo ini menambah ${lift.toFixed(1)} poin persentase pelanggan yang datang lagi.`
            : "Belum terlihat tambahan dibanding yang tidak dikirimi."}{" "}
        Dihitung sampai {formatDate(report.windowEndsAt)}. Voucher dipakai {formatNumber(report.vouchersUsed)} dari {formatNumber(report.vouchersIssued)}.
        {report.cost > 0 && ` Biaya kirim ${formatIdr(report.cost)}.`}
      </p>
    </div>
  );
}

/** `showResults` is false for staff limited to some stores: a campaign's numbers cover every store. */
function CampaignRow({
  slug,
  campaign,
  report,
  canSend,
  showResults,
  index,
}: {
  slug: string;
  campaign: CampaignSummary;
  report: CampaignReport | null;
  canSend: boolean;
  showResults: boolean;
  index: number;
}) {
  const c = campaign.counts;
  const reached = c.sent + c.delivered + c.read;
  // Cancelling stops only what the dispatcher has not taken (ADR-069). Messages it took are sent or
  // still retrying, so a promo some customers received is not called "Dibatalkan" (review of #412).
  const partlySent = campaign.status === "cancelled" && reached + c.queued > 0;
  const status = partlySent ? { label: "Dihentikan, sebagian terkirim", tone: "warn" } : CAMPAIGN_STATUS[campaign.status];
  return (
    <details className="crm-details crm-rise" style={{ "--i": index } as CSSProperties}>
      <summary>
        <span className="crm-summary-main">
          <strong>{campaign.name}</strong>
          <span className="crm-summary-meta">
            {campaign.segmentName} · {campaign.templateName} · {campaign.channel === "whatsapp" ? "WhatsApp" : "Email"}
            {campaign.scheduledAt && ` · ${formatDateTime(campaign.scheduledAt)}`}
          </span>
        </span>
        <span className="crm-summary-meta">
          {showResults && campaign.status !== "draft" && <span>{formatNumber(reached)} terkirim</span>}
          <span className={`crm-status${campaign.status === "sending" ? " crm-live" : ""}`} data-tone={status.tone}>
            {status.label}
          </span>
        </span>
      </summary>
      <div className="crm-details-body">
        {!showResults && campaign.status !== "draft" && (
          <p className="admin-muted">Hasil promo mencakup pelanggan semua cabang, jadi hanya tampil untuk akun yang mengelola semua cabang.</p>
        )}
        {showResults && campaign.status !== "draft" && (
          <Meters
            rows={[
              { label: "Menunggu dikirim", value: c.queued, display: formatNumber(c.queued), color: "var(--crm-warn)" },
              { label: "Terkirim", value: c.sent, display: formatNumber(c.sent), color: "var(--crm-accent)" },
              { label: "Sampai", value: c.delivered, display: formatNumber(c.delivered), color: "var(--crm-good)" },
              { label: "Dibaca", value: c.read, display: formatNumber(c.read), color: "var(--crm-good)" },
              { label: "Gagal", value: c.failed, display: formatNumber(c.failed), color: "var(--crm-bad)" },
              { label: "Tidak dikirim", value: c.suppressed, display: formatNumber(c.suppressed), color: "var(--crm-muted)" },
              // Kept apart from refusals: the weekly limit protecting guests from too many promos.
              { label: "Sudah dapat promo minggu ini", value: c.capped, display: formatNumber(c.capped), color: "var(--crm-muted)" },
              { label: "Sengaja tidak dikirimi", value: c.holdout, display: formatNumber(c.holdout), color: "var(--crm-warm)" },
            ]}
          />
        )}
        {showResults && report && campaign.startedAt && <ReportView report={report} />}
        <p className="admin-muted">
          Ukur hasilnya {campaign.holdoutPercent}% · hitung yang kembali dalam {campaign.attributionDays} hari · dibuat {formatDate(campaign.createdAt)}
        </p>
        {/* A sent promo can still be cancelled while some of its messages wait unclaimed (cancelCampaign). */}
        {canSend && (["draft", "scheduled", "sending"].includes(campaign.status) || (campaign.status === "sent" && c.unclaimed > 0)) && (
          <ActionForm action={cancelCampaignAction.bind(null, slug)} confirm={`Batalkan promo "${campaign.name}"?`} announceSaved={false}>
            <input type="hidden" name="id" value={campaign.id} />
            <SubmitButton variant="danger">Batalkan promo</SubmitButton>
          </ActionForm>
        )}
        {canSend && campaign.status === "sent" && <SendAgain slug={slug} campaignId={campaign.id} />}
      </div>
    </details>
  );
}

/** Reserved for examples (RFC 2606): the preview's links lead nowhere and say so. */
const SAMPLE_SITE = "https://contoh.example";

/**
 * What the text editor's preview fills in (#539): a sample guest, this merchant's sender name and
 * brand, and a sample voucher. Labelled "contoh data" on screen.
 */
function editorSample(sender: string, now: Date): EditorSample {
  const expiresAt = new Date(now.getTime() + 7 * 86_400_000);
  const code = "K7PQ-3XMA";
  const program = { name: "", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 50_000 };
  const until = formatDateId(expiresAt);
  return {
    values: { nama: "Rani", cabang: sender, kode_voucher: code, berlaku_sampai: until, poin_hangus: "120", poin: "1.250", tier: "Silver" },
    rewardWhatsApp: rewardSentence(program, { code, expiresAt }, { bold: true }),
    rewardEmail: rewardSentence(program, { code, expiresAt }),
    code,
    summary: `Potongan ${formatIdr(10_000)} · min. belanja ${formatIdr(50_000)} · sampai ${until}`,
    orderUrl: `${SAMPLE_SITE}/pesan`,
    place: null,
    footer: {
      identity: [sender],
      reason: `Anda menerima email ini karena setuju menerima promo dari ${sender} lewat email.`,
      unsubscribePage: `${SAMPLE_SITE}/berhenti`,
    },
    // Automatic messages are not promos: the reason #535 gives them, and no unsubscribe link.
    accountFooter: { identity: [sender], reason: `Email ini dikirim karena Anda pelanggan ${sender}.`, unsubscribePage: null },
  };
}

function systemTexts(sender: string): SystemText[] {
  return [
    {
      id: "otp",
      label: "Kode verifikasi",
      body: otpText("482913"),
      note: 'Kalimat peringatan "jangan berikan kode ke siapa pun" melindungi tamu dari penipuan, jadi teks ini sama untuk semua merchant. Lewat Qontak atau Meta, kode dikirim dengan teks autentikasi yang ditentukan Meta.',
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
  const [templates, campaigns, automations, segments, programs] = await Promise.all([
    listTemplates(crm, merchantId),
    listCampaigns(crm, merchantId),
    listAutomations(crm, merchantId),
    listSegments(crm, merchantId),
    listVoucherPrograms(crm, merchantId, storeScope),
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
  const provider = whatsAppProvider();
  const offChannels = (["whatsapp", "email"] as const).filter((channel) => modes[channel] === "off");
  const fakeChannels = (["whatsapp", "email"] as const).filter((channel) => modes[channel] === "fake");
  const channelNames = (list: readonly ("whatsapp" | "email")[]) => list.map((c) => (c === "whatsapp" ? "WhatsApp" : "email")).join(" dan ");
  const aiDraft = canSend && getCrmAssistant() !== null && (await aiAssistEnabled(session));
  const [styleTexts, brandRow, senderNames] = await Promise.all([listStyleTexts(crm, merchantId, provider), getBrand(getDb(), merchantId), loadSenderNames(getDb(), merchantId)]);
  const sender = senderNameFor(senderNames, null);
  const emailBrand: EmailBrand = {
    name: brandRow?.name ?? sender,
    logoUrl: brandRow?.logoUrl ?? null,
    primary: brandRow?.palette.primary ?? "#1f5c4b",
    primaryText: brandRow?.palette.primaryText ?? "#1f5c4b",
    instagram: brandRow?.instagram ?? null,
    tiktok: brandRow?.tiktok ?? null,
    whatsapp: brandRow?.whatsapp ?? null,
    websiteUrl: brandRow?.websiteUrl ?? null,
    mapsUrl: brandRow?.mapsUrl ?? null,
  };

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Kirim pesan</h1>
          <p className="admin-muted">Promo hanya dikirim ke pelanggan yang setuju menerima. Sebagian kecil sengaja tidak dikirimi, supaya hasilnya bisa dibandingkan.</p>
          {storeScope && (
            <p className="admin-muted">Akun Anda hanya mengelola cabang tertentu. Pesan dikirim ke pelanggan semua cabang, jadi isi pesan, promo, dan pesan otomatis hanya bisa dilihat.</p>
          )}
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
          <h2 style={{ margin: 0 }}>Kirim promo</h2>
        </header>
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
                      <span>Isi pesan</span>
                      <select name="templateId" required>
                        {marketing.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} · {t.channel === "whatsapp" ? "WhatsApp" : "Email"}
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
                      <span>Ukur hasilnya (%)</span>
                      <input name="holdoutPercent" inputMode="numeric" defaultValue={10} />
                    </label>
                    <label>
                      <span>Hitung yang kembali dalam (hari)</span>
                      <input name="attributionDays" inputMode="numeric" defaultValue={7} />
                    </label>
                  </div>
                  <fieldset className="crm-choices">
                    <legend>Kirim</legend>
                    <label>
                      <input type="radio" name="when" value="draft" defaultChecked /> Simpan draf
                    </label>
                    <label>
                      <input type="radio" name="when" value="now" /> Sekarang
                    </label>
                    <label>
                      <input type="radio" name="when" value="later" /> Jadwalkan
                    </label>
                    <label>
                      <input type="datetime-local" name="scheduledAt" aria-label="Tanggal dan jam kirim (WIB)" />
                    </label>
                  </fieldset>
                  <SubmitButton>Simpan promo</SubmitButton>
                </ActionForm>
              )}
            </div>
          </details>
        )}
        {campaigns.length === 0 ? (
          <div className="crm-card crm-empty">
            <strong>Belum ada promo</strong>
            <span>Kirim promo ke satu kelompok pelanggan, lalu lihat berapa yang datang lagi dibanding yang sengaja tidak dikirimi.</span>
          </div>
        ) : (
          campaigns.map((c, i) => <CampaignRow key={c.id} slug={slug} campaign={c} report={reports.get(c.id) ?? null} canSend={canSend} showResults={!storeScope} index={i} />)
        )}
      </section>

      <section className="crm-section crm-rise" style={{ "--i": 3 } as CSSProperties}>
        <header className="crm-head">
          <h2 style={{ margin: 0 }}>Pesan otomatis</h2>
          <span className="admin-muted">Terkirim sendiri saat terjadi, satu kali per kejadian.</span>
        </header>
        <div className="crm-grid crm-two">
          {automations.map((a, i) => {
            const trigger = AUTOMATION_TRIGGERS.find((t) => t.key === a.trigger)!;
            return (
              <article key={a.id} className="crm-card crm-rise" data-lift style={{ "--i": i } as CSSProperties}>
                <header>
                  <h3 style={{ margin: 0 }}>{a.name}</h3>
                  <span className={`crm-status${a.isActive ? " crm-live" : ""}`} data-tone={a.isActive ? "good" : ""}>
                    {a.isActive ? "Aktif" : "Mati"}
                  </span>
                </header>
                <p className="admin-muted" style={{ margin: "0 0 8px" }}>
                  {trigger.name}
                  {trigger.daysLabel && ` · ${a.days} hari`} · {a.templateName} · jangan kirim lagi sebelum {a.cooldownDays} hari · {formatNumber(a.sentCount)} terkirim
                </p>
                {canSend && (
                  <ActionForm action={toggleAutomationAction.bind(null, slug)} announceSaved={false}>
                    <input type="hidden" name="id" value={a.id} />
                    <input type="hidden" name="active" value={a.isActive ? "false" : "true"} />
                    <SubmitButton variant="quiet">{a.isActive ? "Matikan" : "Nyalakan"}</SubmitButton>
                  </ActionForm>
                )}
              </article>
            );
          })}
        </div>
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
                      {AUTOMATION_TRIGGERS.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.name} · {t.description}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>
                      Hari <small>untuk lama tidak datang / poin hangus</small>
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
          sample={editorSample(sender, new Date())}
          save={saveStyleTextAction.bind(null, slug)}
          reset={resetStyleTextAction.bind(null, slug)}
        />
        <h3 className="crm-texts-own">Isi pesan buatan sendiri</h3>
        {canSend && (
          <details className="crm-details crm-new">
            <summary>+ Isi pesan baru</summary>
            <div className="crm-details-body">
              <TemplateForm slug={slug} template={null} aiDraft={aiDraft} />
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
                  {provider === "qontak" && t.channel === "whatsapp" && !t.providerTemplateName && " · Menunggu disetujui WhatsApp, pesan ditahan dulu"}
                </span>
              </span>
            </summary>
            <div className="crm-details-body">{canSend ? <TemplateForm slug={slug} template={t} aiDraft={aiDraft} /> : <p className="crm-template-preview">{t.body}</p>}</div>
          </details>
        ))}
      </section>
    </>
  );
}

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
  type WhatsAppProvider,
} from "@/server/crm/messaging";
import { getCrmAssistant } from "@/server/ai/crm-assistant";
import { aiAssistEnabled } from "@/server/telemetry/staff";
import { listSegments } from "@/server/crm/segments";
import { listVoucherPrograms } from "@/server/crm/vouchers";
import {
  cancelCampaignAction,
  draftTemplateAction,
  saveAutomationAction,
  saveCampaignAction,
  saveTemplateAction,
  toggleAutomationAction,
} from "../actions";
import { Meters } from "../_ui/Charts";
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

function TemplateForm({ slug, template, aiDraft, provider }: { slug: string; template: Template | null; aiDraft: boolean; provider: WhatsAppProvider }) {
  const key = template?.id ?? "new";
  return (
    <ActionForm action={saveTemplateAction.bind(null, slug)} className="admin-form">
      {template && <input type="hidden" name="id" value={template.id} />}
      <div className="crm-fields">
        <label>
          <span>Nama template</span>
          <input name="name" defaultValue={template?.name ?? ""} maxLength={80} required />
        </label>
        <label>
          <span>Tujuan</span>
          <select name="purpose" defaultValue={template?.purpose ?? "marketing"}>
            <option value="marketing">Promo (butuh izin pelanggan)</option>
            <option value="transactional">Info akun (poin, tier, terima kasih)</option>
          </select>
        </label>
        {provider === "qontak" ? (
          <>
            <label>
              <span>
                ID template Qontak <small>khusus WhatsApp</small>
              </span>
              <input
                name="providerTemplateName"
                defaultValue={template?.providerTemplateName ?? ""}
                maxLength={80}
                spellCheck={false}
                autoComplete="off"
                placeholder="Contoh: 0f8e0c1a-…"
                aria-describedby={`qontak-id-hint-${key}`}
              />
              <small id={`qontak-id-hint-${key}`} className="admin-muted">
                Salin dari template yang sudah disetujui di Qontak. Tanpa ID ini, pesan WhatsApp menunggu di antrean.
              </small>
            </label>
            <label>
              <span>
                Urutan variabel di template Qontak <small>khusus WhatsApp</small>
              </span>
              <input
                name="providerVariables"
                defaultValue={template?.providerVariables?.join(", ") ?? ""}
                maxLength={200}
                spellCheck={false}
                autoComplete="off"
                placeholder="Contoh: nama, poin"
                aria-describedby={`qontak-vars-hint-${key}`}
              />
              <small id={`qontak-vars-hint-${key}`} className="admin-muted">
                Variabel untuk {"{{1}}"}, {"{{2}}"}, dan seterusnya di template Qontak. Kosongkan untuk memakai urutan di isi pesan.
              </small>
            </label>
          </>
        ) : (
          <label>
            <span>
              Nama template WhatsApp <small>yang disetujui Meta, jika ada</small>
            </span>
            <input name="providerTemplateName" defaultValue={template?.providerTemplateName ?? ""} maxLength={80} />
          </label>
        )}
      </div>
      <TemplateEditor
        variables={TEMPLATE_VARIABLES}
        defaultBody={template?.body ?? "Halo {{nama}}, "}
        defaultChannel={template?.channel ?? "whatsapp"}
        defaultSubject={template?.subject ?? ""}
        draftAction={aiDraft ? draftTemplateAction.bind(null, slug) : undefined}
      />
      <SubmitButton>{template ? "Simpan template" : "Buat template"}</SubmitButton>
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
            {formatNumber(report.treated.converted)} dari {formatNumber(report.treated.customers)} order lagi · {formatIdr(report.treated.revenue)}
          </small>
        </div>
        <div>
          <small className="admin-muted">Grup pembanding (tidak dikirimi)</small>
          <strong>{formatPercent(report.holdout.conversionRate, 1)}</strong>
          <small className="admin-muted">
            {formatNumber(report.holdout.converted)} dari {formatNumber(report.holdout.customers)} order lagi
          </small>
        </div>
      </div>
      <p className="crm-hint">
        {lift === null
          ? "Selisih dengan grup pembanding muncul setelah kedua grup punya anggota."
          : lift > 0
            ? `Kampanye menambah ${lift.toFixed(1)} poin persentase pelanggan yang order lagi.`
            : "Belum terlihat tambahan dibanding grup pembanding."}{" "}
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
          <p className="admin-muted">Hasil kampanye mencakup pelanggan semua toko, jadi hanya tampil untuk akun yang mengelola semua toko.</p>
        )}
        {showResults && campaign.status !== "draft" && (
          <Meters
            rows={[
              { label: "Antre", value: c.queued, display: formatNumber(c.queued), color: "var(--crm-warn)" },
              { label: "Terkirim", value: c.sent, display: formatNumber(c.sent), color: "var(--crm-accent)" },
              { label: "Sampai", value: c.delivered, display: formatNumber(c.delivered), color: "var(--crm-good)" },
              { label: "Dibaca", value: c.read, display: formatNumber(c.read), color: "var(--crm-good)" },
              { label: "Gagal", value: c.failed, display: formatNumber(c.failed), color: "var(--crm-bad)" },
              { label: "Tanpa izin/kontak", value: c.suppressed, display: formatNumber(c.suppressed), color: "var(--crm-muted)" },
              { label: "Pembanding", value: c.holdout, display: formatNumber(c.holdout), color: "var(--crm-warm)" },
            ]}
          />
        )}
        {showResults && report && campaign.startedAt && <ReportView report={report} />}
        <p className="admin-muted">
          Grup pembanding {campaign.holdoutPercent}% · atribusi {campaign.attributionDays} hari · dibuat {formatDate(campaign.createdAt)}
        </p>
        {canSend && ["draft", "scheduled", "sending"].includes(campaign.status) && (
          <ActionForm action={cancelCampaignAction.bind(null, slug)} confirm={`Batalkan kampanye "${campaign.name}"?`} announceSaved={false}>
            <input type="hidden" name="id" value={campaign.id} />
            <SubmitButton variant="danger">Batalkan kampanye</SubmitButton>
          </ActionForm>
        )}
      </div>
    </details>
  );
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

  return (
    <>
      <header className="crm-head crm-rise">
        <div>
          <h1>Pesan WhatsApp dan email</h1>
          <p className="admin-muted">Promo hanya dikirim ke pelanggan yang setuju menerima. Sebagian kecil sengaja tidak dikirimi, supaya hasilnya bisa dibandingkan.</p>
          {storeScope && (
            <p className="admin-muted">Akun Anda hanya mengelola toko tertentu. Pesan dikirim ke pelanggan semua toko, jadi template, kampanye, dan otomasi hanya bisa dilihat.</p>
          )}
        </div>
      </header>

      {offChannels.length > 0 && (
        <p className="crm-hint crm-rise" style={{ "--i": 1, marginBottom: 12 } as CSSProperties}>
          Pengirim {channelNames(offChannels)} belum tersambung. Pesannya disiapkan dan menunggu di antrean sampai penyedia dipasang.
        </p>
      )}
      {fakeChannels.length > 0 && (
        <p className="crm-hint crm-rise" style={{ "--i": 1, marginBottom: 12 } as CSSProperties}>
          Mode uji untuk {channelNames(fakeChannels)}: pesan ditandai terkirim tanpa benar-benar dikirim.
        </p>
      )}

      <section className="crm-section crm-rise" style={{ "--i": 2, marginTop: 0 } as CSSProperties}>
        <header className="crm-head">
          <h2 style={{ margin: 0 }}>Kampanye</h2>
        </header>
        {canSend && (
          <details className="crm-details crm-new" style={{ marginBottom: 10 }}>
            <summary>+ Kampanye baru</summary>
            <div className="crm-details-body">
              {segments.length === 0 || marketing.length === 0 ? (
                <p className="admin-muted">Buat dulu {segments.length === 0 ? "segmen penerima" : ""}{segments.length === 0 && marketing.length === 0 ? " dan " : ""}{marketing.length === 0 ? "template promo" : ""}.</p>
              ) : (
                <ActionForm action={saveCampaignAction.bind(null, slug)} className="admin-form" resetOnSave>
                  <div className="crm-fields">
                    <label>
                      <span>Nama kampanye</span>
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
                      <span>Template</span>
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
                      <span>Grup pembanding (%)</span>
                      <input name="holdoutPercent" inputMode="numeric" defaultValue={10} />
                    </label>
                    <label>
                      <span>Hitung hasil selama (hari)</span>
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
                  <SubmitButton>Simpan kampanye</SubmitButton>
                </ActionForm>
              )}
            </div>
          </details>
        )}
        {campaigns.length === 0 ? (
          <div className="crm-card crm-empty">
            <strong>Belum ada kampanye</strong>
            <span>Kirim promo ke satu segmen, lalu lihat berapa yang kembali order dibanding grup pembanding.</span>
          </div>
        ) : (
          campaigns.map((c, i) => <CampaignRow key={c.id} slug={slug} campaign={c} report={reports.get(c.id) ?? null} canSend={canSend} showResults={!storeScope} index={i} />)
        )}
      </section>

      <section className="crm-section crm-rise" style={{ "--i": 3 } as CSSProperties}>
        <header className="crm-head">
          <h2 style={{ margin: 0 }}>Otomasi</h2>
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
                  {trigger.daysLabel && ` · ${a.days} hari`} · {a.templateName} · jeda {a.cooldownDays} hari · {formatNumber(a.sentCount)} terkirim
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
            <summary>+ Otomasi baru</summary>
            <div className="crm-details-body">
              <ActionForm action={saveAutomationAction.bind(null, slug)} className="admin-form" resetOnSave>
                <div className="crm-fields">
                  <label>
                    <span>Nama</span>
                    <input name="name" maxLength={80} required placeholder="Contoh: Ucapan ulang tahun" />
                  </label>
                  <label>
                    <span>Pemicu</span>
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
                      Hari <small>untuk lama tidak order / poin hangus</small>
                    </span>
                    <input name="days" inputMode="numeric" defaultValue={30} />
                  </label>
                  <label>
                    <span>Template</span>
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
                    <span>Jeda minimal antar pesan (hari)</span>
                    <input name="cooldownDays" inputMode="numeric" defaultValue={30} />
                  </label>
                </div>
                <label className="admin-check">
                  <input type="checkbox" name="isActive" defaultChecked /> Langsung aktif
                </label>
                <SubmitButton>Buat otomasi</SubmitButton>
              </ActionForm>
            </div>
          </details>
        )}
      </section>

      <section className="crm-section crm-rise" style={{ "--i": 4 } as CSSProperties}>
        <header className="crm-head">
          <h2 style={{ margin: 0 }}>Template</h2>
          <span className="admin-muted">Variabel diisi otomatis per pelanggan.</span>
        </header>
        {canSend && (
          <details className="crm-details crm-new">
            <summary>+ Template baru</summary>
            <div className="crm-details-body">
              <TemplateForm slug={slug} template={null} aiDraft={aiDraft} provider={provider} />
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
                  {provider === "qontak" && t.channel === "whatsapp" && !t.providerTemplateName && " · Belum ada ID template Qontak, pesan menunggu"}
                </span>
              </span>
            </summary>
            <div className="crm-details-body">{canSend ? <TemplateForm slug={slug} template={t} aiDraft={aiDraft} provider={provider} /> : <p className="crm-template-preview">{t.body}</p>}</div>
          </details>
        ))}
      </section>
    </>
  );
}

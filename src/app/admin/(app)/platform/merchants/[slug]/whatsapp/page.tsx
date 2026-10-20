import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { requirePlatformAdmin } from "@/server/auth/session";
import { crmDb } from "@/server/crm/db";
import { TEMPLATE_VARIABLES, senderModes, whatsAppNeedsTemplate, whatsAppProvider } from "@/server/crm/messaging";
import { listCustomWhatsAppTemplates, listStyleSetup, numberedBody, styleVariables } from "@/server/crm/styles";
import { getDb } from "@/server/db/client";
import { getPlatformMerchant } from "@/server/platform/merchants";
import { whatsAppTemplateAction } from "../../../actions";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return { title: `WhatsApp ${slug} · Konsol platform` };
}

const VARIABLE_LABEL = new Map<string, string>(TEMPLATE_VARIABLES.map((v) => [v.key, v.label]));

/** One template's Qontak id and variable order, with the exact text to register. */
function ProviderForm({
  merchantId,
  styleKey,
  templateId,
  body,
  providerTemplateName,
  providerVariables,
  qontak,
}: {
  merchantId: string;
  styleKey: string;
  templateId: string;
  body: string;
  providerTemplateName: string | null;
  providerVariables: string[] | null;
  qontak: boolean;
}) {
  const order = providerVariables?.length ? providerVariables : styleVariables({ key: styleKey, label: "", purpose: "marketing", body });
  const id = styleKey || templateId;
  return (
    <ActionForm action={whatsAppTemplateAction.bind(null, merchantId)} className="admin-form studio-form-grid">
      <input type="hidden" name="styleKey" value={styleKey} />
      <input type="hidden" name="templateId" value={templateId} />
      <div>
        <p className="admin-muted">Daftarkan teks ini apa adanya di Qontak:</p>
        <pre className="platform-template-body">{numberedBody(body, providerVariables)}</pre>
        <ol className="platform-template-vars">
          {order.map((key) => (
            <li key={key}>
              <code>{`{{${key}}}`}</code> {VARIABLE_LABEL.get(key) ?? key}
            </li>
          ))}
        </ol>
      </div>
      <label>
        {qontak ? "ID template Qontak" : "Nama template WhatsApp"}
        <input
          name="providerTemplateName"
          defaultValue={providerTemplateName ?? ""}
          maxLength={80}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`wa-id-hint-${id}`}
        />
        <small id={`wa-id-hint-${id}`} className="admin-muted">
          Salin setelah template disetujui. Kosongkan untuk menahan pesan dengan template ini di antrean.
        </small>
      </label>
      <label>
        Urutan variabel
        <input
          name="providerVariables"
          defaultValue={providerVariables?.join(", ") ?? ""}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          placeholder={order.join(", ")}
          aria-describedby={`wa-vars-hint-${id}`}
        />
        <small id={`wa-vars-hint-${id}`} className="admin-muted">
          Kosongkan untuk memakai urutan di atas. Isi hanya bila template di Qontak memakai urutan lain.
        </small>
      </label>
      <SubmitButton>Simpan</SubmitButton>
    </ActionForm>
  );
}

/**
 * The merchant's WhatsApp set-up (#400, ADR-069). The owner picks a message style in Studio and never
 * sees a template id; a platform admin registers each style in the merchant's Qontak account and
 * enters its id here. Messages with a style that has no id wait in the queue. A provider that sends
 * free text (OpenWA, ADR-073) needs no id, so the page only says every style is ready.
 */
export default async function PlatformWhatsAppPage({ params }: { params: Promise<{ slug: string }> }) {
  await requirePlatformAdmin();
  const { slug } = await params;
  const db = getDb();
  const merchant = await getPlatformMerchant(db, slug);
  if (!merchant) notFound();
  const crm = crmDb(db);
  const [styles, custom] = await Promise.all([listStyleSetup(crm, merchant.id), listCustomWhatsAppTemplates(crm, merchant.id)]);
  const qontak = whatsAppProvider() === "qontak";
  const ready = styles.filter((s) => s.providerTemplateName).length;

  if (!whatsAppNeedsTemplate()) {
    // No template is needed, but a message only leaves once the gateway's settings are complete.
    const live = senderModes().whatsapp === "live";
    return (
      <>
        <Link href={`/admin/platform/merchants/${merchant.slug}`} className="platform-back">
          <ArrowLeft size={16} aria-hidden="true" /> {merchant.name}
        </Link>
        <header className="studio-page-head">
          <p className="studio-eyebrow">Merchant · /{merchant.slug}</p>
          <h1>Penyiapan WhatsApp</h1>
          <p>
            WhatsApp dikirim lewat OpenWA sebagai teks biasa, jadi tidak perlu template atau ID template. Semua {styles.length} gaya pesan
            {custom.length > 0 ? ` dan ${custom.length} template buatan merchant` : ""} {live ? "siap dikirim." : "tidak perlu disiapkan lagi."}
          </p>
          {!live && (
            <p role="status">
              <strong>WhatsApp belum tersambung:</strong> pengaturan OpenWA di server belum lengkap, jadi pesan menunggu di antrean.
            </p>
          )}
        </header>
        <section className="studio-section" aria-labelledby="wa-styles">
          <h2 id="wa-styles">Gaya pesan</h2>
          <ul className="platform-wa-list">
            {styles.map(({ style }) => (
              <li key={style.key}>
                <strong>{style.label}</strong>{" "}
                <span className="studio-chip" data-tone="success">
                  Siap
                </span>
              </li>
            ))}
          </ul>
        </section>
      </>
    );
  }

  return (
    <>
      <Link href={`/admin/platform/merchants/${merchant.slug}`} className="platform-back">
        <ArrowLeft size={16} aria-hidden="true" /> {merchant.name}
      </Link>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Merchant · /{merchant.slug}</p>
        <h1>Penyiapan WhatsApp</h1>
        <p>
          {ready} dari {styles.length} gaya pesan sudah punya ID template. Owner memilih gaya pesan di Studio; di sini Anda mencatat template
          yang sudah disetujui di akun {qontak ? "Qontak" : "WhatsApp"} merchant ini.
        </p>
      </header>

      <section className="studio-section" aria-labelledby="wa-styles">
        <h2 id="wa-styles">Gaya pesan</h2>
        <ul className="platform-wa-list">
          {styles.map(({ style, body, providerTemplateName, providerVariables }) => (
            <li key={style.key}>
              <details>
                <summary>
                  <strong>{style.label}</strong>{" "}
                  <span className="studio-chip" data-tone={providerTemplateName ? "success" : "warning"}>
                    {providerTemplateName ? "Siap" : "Belum ada ID"}
                  </span>{" "}
                  <span className="admin-muted">{style.purpose === "marketing" ? "Kategori Marketing" : "Kategori Utility"}</span>
                </summary>
                <ProviderForm
                  merchantId={merchant.id}
                  styleKey={style.key}
                  templateId=""
                  body={body}
                  providerTemplateName={providerTemplateName}
                  providerVariables={providerVariables}
                  qontak={qontak}
                />
              </details>
            </li>
          ))}
        </ul>
      </section>

      {custom.length > 0 && (
        <section className="studio-section" aria-labelledby="wa-custom">
          <h2 id="wa-custom">Template buatan merchant</h2>
          <p className="admin-muted">Bila owner mengubah isi template, ID-nya dikosongkan dan template perlu didaftarkan ulang.</p>
          <ul className="platform-wa-list">
            {custom.map((t) => (
              <li key={t.id}>
                <details>
                  <summary>
                    <strong>{t.name}</strong>{" "}
                    <span className="studio-chip" data-tone={t.providerTemplateName ? "success" : "warning"}>
                      {t.providerTemplateName ? "Siap" : "Belum ada ID"}
                    </span>
                  </summary>
                  <ProviderForm
                    merchantId={merchant.id}
                    styleKey=""
                    templateId={t.id}
                    body={t.body}
                    providerTemplateName={t.providerTemplateName}
                    providerVariables={t.providerVariables}
                    qontak={qontak}
                  />
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

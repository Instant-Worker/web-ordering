import Link from "next/link";
import { ClipboardList, Plus } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { FormTemplateEditor } from "@/components/admin/FormTemplateEditor";
import { FORM_LIMITS } from "@/lib/ordering/forms";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { accessibleStoreIds } from "@/server/stores/access";
import { listFormTemplates } from "@/server/stores/forms";
import { deleteFormTemplateAction, saveFormTemplateAction } from "../stores/actions";

export const metadata = { title: "Form pesanan · Servana Studio" };

/** Order forms (ADR-038): questions guests answer at checkout, attached to a channel or order mode on a store's page. */
export default async function FormsPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat form pesanan {access.merchantName}.</p>;
  }
  const db = getDb();
  const [templates, restricted] = await Promise.all([
    listFormTemplates(db, access.merchantId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  // Every store shares these forms, so staff limited to some stores read them but do not change them.
  const canWrite = hasPermission(access, "store.write") && !restricted;
  const save = saveFormTemplateAction.bind(null, slug);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Form pesanan</p>
        <h1>Form pesanan</h1>
        <p>
          Pertanyaan yang diisi tamu saat checkout, misalnya nomor kamar dan nomor bed untuk room service. Pasang form di cara pesan
          atau mode pesanan di <Link href={`/admin/m/${slug}/stores`}>halaman toko</Link>. Jawaban tamu tampil di Counter, tiket
          dapur, struk dan catatan pesanan di POS.
        </p>
      </header>

      {templates.length === 0 && <p className="studio-empty">Belum ada form. Buat yang pertama di bawah.</p>}

      {templates.map((template) => (
        <section key={template.id} id={`form-${template.id}`} className="studio-section" aria-labelledby={`judul-${template.id}`}>
          <header>
            <span className="studio-icon-tile" aria-hidden="true"><ClipboardList size={20} /></span>
            <div>
              <h2 id={`judul-${template.id}`}>{template.name}</h2>
              <p>
                {template.usedBy.length
                  ? `Dipakai di ${template.usedBy.join(", ")}. Perubahan berlaku untuk pesanan berikutnya; pesanan lama tetap menyimpan jawabannya.`
                  : "Belum dipasang di cara pesan atau mode pesanan mana pun."}
              </p>
            </div>
          </header>
          <FormTemplateEditor action={save} template={template} disabled={!canWrite} />
          {canWrite && template.usedBy.length === 0 && (
            <ActionForm
              action={deleteFormTemplateAction.bind(null, slug)}
              className="studio-inline-form"
              confirm={`Hapus form ${template.name}?`}
              announceSaved={false}
              aria-label={`Hapus form ${template.name}`}
            >
              <input type="hidden" name="templateId" value={template.id} />
              <SubmitButton variant="danger">Hapus form</SubmitButton>
            </ActionForm>
          )}
        </section>
      ))}

      {canWrite && (
        <section id="form-baru" className="studio-section" aria-labelledby="judul-form-baru">
          <header>
            <span className="studio-icon-tile" aria-hidden="true"><Plus size={20} /></span>
            <div>
              <h2 id="judul-form-baru">Form baru</h2>
              <p>Paling banyak {FORM_LIMITS.fields} pertanyaan. Jenis angka hanya menerima digit, pilihan hanya menerima salah satu pilihan yang Anda tulis.</p>
            </div>
          </header>
          {/* Keyed by the count, so the editor starts empty again after a form is created. */}
          <FormTemplateEditor key={templates.length} action={save} template={null} />
        </section>
      )}
    </>
  );
}

import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { getDb } from "@/server/db/client";
import { getRobotSettings, MAX_NAME_LENGTH } from "@/server/robot/settings";
import { requireWaOrderAccess } from "../access";
import { saveCharacterAction } from "../robot-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Karakter · Servana Studio" };

export default async function KakServiCharacterPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, wholeMerchant } = await requireWaOrderAccess(slug);
  const settings = await getRobotSettings(getDb(), access.merchantId);

  return (
    <>
      {!wholeMerchant && <PermissionNotice label="Ubah pengaturan Kak Servi (perlu akses ke semua cabang)" />}
      <section className="crm-card crm-section crm-rise" aria-labelledby="robot-character">
        <h2 id="robot-character">Nama</h2>
        <p className="admin-muted">Nama yang dibaca tamu di tombol dan di chat. Gaya bahasa diatur di tab WhatsApp.</p>
        <ActionForm action={saveCharacterAction.bind(null, slug)} className="summary-form" aria-label="Nama Kak Servi">
          <ActionField name="displayName" label="Nama tampilan" hint="1 sampai 30 huruf." defaultValue={settings.displayName} maxLength={MAX_NAME_LENGTH} disabled={!wholeMerchant} />
          {wholeMerchant && (
            <div className="reports-actions">
              <SubmitButton>Simpan</SubmitButton>
            </div>
          )}
        </ActionForm>
      </section>
    </>
  );
}

import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { getDb } from "@/server/db/client";
import { getExcludedCategoryIds, getRobotSettings, type OfferLevel } from "@/server/robot/settings";
import { requireWaOrderAccess } from "../access";
import { saveOfferRulesAction } from "../robot-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Aturan tawaran · Servana Studio" };

const LEVELS: { value: OfferLevel; label: string; hint: string }[] = [
  { value: "off", label: "Mati", hint: "Kak Servi tidak menawarkan apa pun." },
  { value: "soft", label: "Halus", hint: "Menawarkan satu hidangan pelengkap bila pas." },
  { value: "active", label: "Aktif", hint: "Menawarkan lebih sering, tetap paling banyak satu tawaran per giliran." },
];

export default async function KakServiOffersPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, wholeMerchant } = await requireWaOrderAccess(slug);
  const db = getDb();
  const [settings, excluded, categories] = await Promise.all([
    getRobotSettings(db, access.merchantId),
    getExcludedCategoryIds(db, access.merchantId),
    db.selectFrom("categories").select(["id", "name"]).where("merchant_id", "=", access.merchantId).orderBy("sort_order").orderBy("name").execute(),
  ]);

  return (
    <>
      {!wholeMerchant && <PermissionNotice label="Ubah pengaturan Kak Servi (perlu akses ke semua cabang)" />}
      <section className="crm-card crm-section crm-rise" aria-labelledby="robot-offers">
        <h2 id="robot-offers">Tawaran tambahan</h2>
        <p className="admin-muted">Harga dan ketersediaan selalu dibaca dari menu. Tawaran mati sampai Anda menyalakannya.</p>
        <ActionForm action={saveOfferRulesAction.bind(null, slug)} className="summary-form" aria-label="Aturan tawaran Kak Servi">
          <fieldset>
            <legend>Tingkat tawaran</legend>
            {LEVELS.map((level) => (
              <label key={level.value} className="summary-switch">
                <input type="radio" name="offerLevel" value={level.value} defaultChecked={settings.offerLevel === level.value} disabled={!wholeMerchant} />
                <span>
                  {level.label}. {level.hint}
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Kategori yang tidak pernah ditawarkan</legend>
            {categories.length === 0 ? (
              <p className="admin-muted">Belum ada kategori.</p>
            ) : (
              categories.map((c) => (
                <label key={c.id} className="summary-switch">
                  <input type="checkbox" name="excluded" value={c.id} defaultChecked={excluded.includes(c.id)} disabled={!wholeMerchant} />
                  <span>{c.name}</span>
                </label>
              ))
            )}
          </fieldset>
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

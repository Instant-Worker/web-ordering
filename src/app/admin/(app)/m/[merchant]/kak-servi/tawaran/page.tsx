import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { getDb } from "@/server/db/client";
import { BUILT_WAYS, getExcludedCategoryIds, getRobotSettings, type OfferLevel } from "@/server/robot/settings";
import { requireWaOrderAccess } from "../access";
import { saveOfferRulesAction } from "../robot-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Aturan tawaran · Servana Studio" };

const LEVELS: { value: OfferLevel; label: string; hint: string }[] = [
  { value: "off", label: "Mati", hint: "Kak Servi tidak menawarkan apa pun." },
  { value: "soft", label: "Halus", hint: "Menawarkan pelengkap dari aturan pasangan menu dan menu yang sering dipesan bareng." },
  { value: "active", label: "Aktif", hint: "Menambah menu yang sering dipesan pada jam dan jenis pesanan itu. Tetap paling banyak satu tawaran per giliran dan dua per percakapan." },
];

/** The ways with their own switch. A way runs only when the level above allows it and its box is ticked. */
const WAYS: { value: (typeof BUILT_WAYS)[number]; label: string; hint: string }[] = [
  { value: "complement", label: "Pelengkap setelah menu utama", hint: "Dari aturan pasangan menu di Saran tambahan." },
  { value: "together", label: "Sering dipesan bareng", hint: "Dari pesanan lunas di semua cabang dalam 180 hari terakhir." },
  { value: "context", label: "Konteks jam dan jenis pesanan", hint: "Menu yang sering dipesan di cabang ini pada jam dan jenis pesanan yang sama (90 hari terakhir)." },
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
            <legend>Cara menawarkan</legend>
            {WAYS.map((way) => (
              <label key={way.value} className="summary-switch">
                <input type="checkbox" name="ways" value={way.value} defaultChecked={!settings.waysOff.includes(way.value)} disabled={!wholeMerchant} />
                <span>
                  {way.label}. {way.hint}
                </span>
              </label>
            ))}
            <p className="admin-muted">Tanpa centang, Kak Servi tidak menawarkan apa pun.</p>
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

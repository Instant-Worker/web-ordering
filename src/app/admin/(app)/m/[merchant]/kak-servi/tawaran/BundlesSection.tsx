import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { getDb } from "@/server/db/client";
import { BUNDLE_MAX_ITEMS, BUNDLE_MIN_ITEMS, MAX_BUNDLES, listBundles } from "@/server/robot/bundles";
import { deleteBundleAction, saveBundleAction } from "../robot-actions";

/** The packages Kak Servi may offer (ROB-05b): a menu item that is the package and the items it replaces. */
export async function BundlesSection({ slug, merchantId, canEdit }: { slug: string; merchantId: string; canEdit: boolean }) {
  const db = getDb();
  const [bundles, dishes] = await Promise.all([
    listBundles(db, merchantId),
    db.selectFrom("dishes").select(["id", "name"]).where("merchant_id", "=", merchantId).where("kind", "=", "item").where("is_active", "=", true).where("deleted_at", "is", null).orderBy("name").execute(),
  ]);
  const name = new Map(dishes.map((d) => [d.id, d.name]));
  return (
    <section className="crm-card crm-section crm-rise" aria-labelledby="robot-bundles">
      <h2 id="robot-bundles">Paket hemat</h2>
      <p className="admin-muted">
        Buat dulu paketnya sebagai item menu dengan harganya sendiri, tanpa pilihan wajib. Di sini Anda menyebut item mana yang diganti paket itu. Kak Servi menawarkannya bila keranjang tamu sudah berisi semua item itu (tanpa pilihan khusus) dan harga paket di cabang itu lebih murah dari jumlah harga item. Hematnya dihitung dari menu, bukan diketik. Perlu cara «Paket hemat» menyala di atas. Paling banyak {MAX_BUNDLES} paket.
      </p>
      {bundles.length > 0 && (
        <ul className="admin-list">
          {bundles.map((bundle) => (
            <li key={bundle.id}>
              <strong>{name.get(bundle.bundleDishId) ?? "Item menu tidak aktif"}</strong> menggantikan {bundle.componentDishIds.map((id) => name.get(id) ?? "item tidak aktif").join(", ")}
              {canEdit && (
                <ActionForm action={deleteBundleAction.bind(null, slug)} aria-label={`Hapus paket ${name.get(bundle.bundleDishId) ?? ""}`} confirm="Hapus paket ini?">
                  <input type="hidden" name="id" value={bundle.id} />
                  <SubmitButton variant="quiet">Hapus</SubmitButton>
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <ActionForm action={saveBundleAction.bind(null, slug)} className="summary-form" aria-label="Tambah paket hemat" resetOnSave>
          <label>
            Item paket
            <select name="bundleDishId" required defaultValue="">
              <option value="" disabled>
                Pilih item
              </option>
              {dishes.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          {Array.from({ length: BUNDLE_MAX_ITEMS }, (_, index) => (
            <label key={index}>
              Item yang diganti {index + 1}
              {index < BUNDLE_MIN_ITEMS ? "" : " (boleh kosong)"}
              <select name="componentDishIds" required={index < BUNDLE_MIN_ITEMS} defaultValue="">
                <option value="">{index < BUNDLE_MIN_ITEMS ? "Pilih item" : "Tidak ada"}</option>
                {dishes.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <div className="reports-actions">
            <SubmitButton>Simpan paket</SubmitButton>
          </div>
        </ActionForm>
      )}
    </section>
  );
}

import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { formatPhone } from "@/server/crm/contact";
import { getDb } from "@/server/db/client";
import { getWaOrderSettings, listStaffContacts, orderLink, sharedNumber } from "@/server/order/wa/settings";
import { listMenuBooks, loadMenuBookChoices } from "@/server/order/wa/menu-book-store";
import { getReadiness } from "@/server/order/wa/readiness";
import { numberView } from "@/server/whatsapp/choose-sender";
import { getMerchantNumber } from "@/server/whatsapp/merchant-number";
import { MenuBookCard } from "./MenuBookCard";
import { NumberCard } from "./NumberCard";
import { ReadinessCard } from "./ReadinessCard";
import { addWaStaffAction, removeWaStaffAction, saveWaOrderSettingsAction } from "./actions";
import { requireWaOrderAccess } from "./access";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Servana Studio" };

const TONE_LABEL = { santai: "Santai", formal: "Formal", english: "English" } as const;

export default async function OrderWaPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access, wholeMerchant, reach } = await requireWaOrderAccess(slug);
  const db = getDb();
  const [settings, allStores, phone, number, view, readiness, books, bookChoices] = await Promise.all([
    getWaOrderSettings(db, access.merchantId),
    listStaffContacts(db, access.merchantId),
    sharedNumber(db, process.env),
    getMerchantNumber(db, access.merchantId),
    numberView(db, access.merchantId, new Date(), process.env),
    getReadiness(db, access.merchantId, slug, process.env),
    listMenuBooks(db, access.merchantId),
    loadMenuBookChoices(db, access.merchantId),
  ]);
  // Staff limited to some branches see only those.
  const stores = reach ? allStores.filter((s) => reach.has(s.storeId)) : allStores;
  const visibleBooks = reach ? books.filter((b) => reach.has(b.storeId)) : books;

  return (
    <>
      {!wholeMerchant && <PermissionNotice label="Ubah pengaturan order WhatsApp (perlu akses ke semua cabang)" />}

      <p className="admin-muted">Tamu menulis &quot;PESAN&quot; dan kode toko ke WhatsApp Servana, menyebut pesanannya, lalu membayar di kasir.</p>

      <ReadinessCard items={readiness} />

      <MenuBookCard slug={slug} books={visibleBooks} choices={bookChoices} canEdit={wholeMerchant} />

      <NumberCard slug={slug} number={number} sharedPhone={phone} fellBack={view.fellBack} canEdit={wholeMerchant} />

      <section className="crm-card crm-section crm-rise" aria-labelledby="wa-settings">
        <h2 id="wa-settings">Pengaturan</h2>
        <ActionForm action={saveWaOrderSettingsAction.bind(null, slug)} className="summary-form" aria-label="Pengaturan order WhatsApp">
          <label className="summary-switch">
            <input type="checkbox" name="enabled" defaultChecked={settings.enabled} disabled={!wholeMerchant} />
            <span>Terima pesanan lewat WhatsApp</span>
          </label>
          <label className="summary-switch">
            <input type="checkbox" name="aiEnabled" defaultChecked={settings.aiEnabled} disabled={!wholeMerchant} />
            <span>Balas pesan bebas tamu dengan agen otomatis</span>
          </label>
          <p className="admin-muted">Dimatikan: tamu tetap bisa BENAR, BATAL, dan STAF, tetapi kalimat bebas dialihkan ke staf.</p>
          <label>
            Gaya bahasa
            <select name="tone" defaultValue={settings.tone} disabled={!wholeMerchant}>
              {Object.entries(TONE_LABEL).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <ActionField
            name="codePrefix"
            label="Awalan kode toko"
            hint="Huruf atau angka, 2 sampai 20. Tamu menulis, misalnya, PESAN KOPI-BSD: KOPI awalan ini, BSD kode cabang."
            defaultValue={settings.codePrefix ?? ""}
            autoCapitalize="characters"
            maxLength={20}
            disabled={!wholeMerchant}
          />
          {wholeMerchant && (
            <div className="reports-actions">
              <SubmitButton>Simpan</SubmitButton>
            </div>
          )}
        </ActionForm>
      </section>

      <section className="crm-card crm-section crm-rise" aria-labelledby="wa-staff">
        <h2 id="wa-staff">Nomor staf yang dikabari</h2>
        <p className="admin-muted">
          Staf dikabari saat tamu minta staf atau agen tidak bisa membantu, dan menghubungi tamu sendiri lewat WhatsApp mereka. Cabang tanpa nomor mengabari penerima
          ringkasan harian.
        </p>
        {stores.map((store) => {
          const link = orderLink(phone, settings.codePrefix, store.storeCode);
          return (
            <div key={store.storeId} className="order-wa-store">
              <h3>{store.storeName}</h3>
              {store.phones.length === 0 ? (
                <p className="admin-muted">Belum ada nomor: penerima ringkasan harian yang dikabari.</p>
              ) : (
                <ul className="order-wa-numbers">
                  {store.phones.map((p) => (
                    <li key={p}>
                      {formatPhone(p)}
                      {wholeMerchant && (
                        <ActionForm action={removeWaStaffAction.bind(null, slug, store.storeId, p)} aria-label={`Hapus ${formatPhone(p)} dari ${store.storeName}`}>
                          <SubmitButton variant="quiet">Hapus</SubmitButton>
                        </ActionForm>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {wholeMerchant && (
                <ActionForm action={addWaStaffAction.bind(null, slug, store.storeId)} aria-label={`Tambah nomor staf ${store.storeName}`} resetOnSave>
                  <ActionField name="phone" label="Tambah nomor" hint="Nomor WhatsApp, contoh 0812 3456 7890." type="tel" inputMode="tel" autoComplete="off" />
                  <SubmitButton>Tambah</SubmitButton>
                </ActionForm>
              )}
              {link ? (
                <p className="order-wa-link">
                  Tautan pesan: <a href={link}>{link}</a>
                </p>
              ) : (
                <p className="admin-muted">Tautan pesan muncul setelah awalan kode diisi, cabang punya kode, dan nomor WhatsApp Servana tersambung.</p>
              )}
            </div>
          );
        })}
      </section>
    </>
  );
}

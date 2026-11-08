import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { PermissionNotice } from "@/components/admin/PermissionNotice";
import { getDb } from "@/server/db/client";
import { splitKeyOf, type SplitKey } from "@/server/robot/arms";
import { BUILT_WAYS, getExcludedCategoryIds, getRobotSettings, type OfferLevel } from "@/server/robot/settings";
import { requireWaOrderAccess } from "../access";
import { BundlesSection } from "./BundlesSection";
import { saveOfferRulesAction, saveWaKakServiAction } from "../robot-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Aturan tawaran · Servana Studio" };

const LEVELS: { value: OfferLevel; label: string; hint: string }[] = [
  { value: "off", label: "Mati", hint: "Kak Servi tidak menawarkan apa pun." },
  { value: "soft", label: "Halus", hint: "Menawarkan pelengkap dari aturan pasangan menu dan menu yang sering dipesan bareng." },
  { value: "active", label: "Aktif", hint: "Menambah menu yang sering dipesan pada jam dan jenis pesanan itu, paket hemat, ajakan naik ukuran, dorongan ke ambang, pertanyaan jumlah orang, serta menu favorit dan menu baru untuk tamu terverifikasi. Tetap paling banyak satu tawaran per giliran dan dua per percakapan." },
];

/** The ways with their own switch. A way runs only when the level above allows it and its box is ticked. */
const WAYS: { value: (typeof BUILT_WAYS)[number]; label: string; hint: string }[] = [
  { value: "complement", label: "Pelengkap setelah menu utama", hint: "Dari aturan pasangan menu di Saran tambahan." },
  { value: "together", label: "Sering dipesan bareng", hint: "Dari pesanan lunas di semua cabang dalam 180 hari terakhir." },
  { value: "context", label: "Konteks jam dan jenis pesanan", hint: "Menu yang sering dipesan di cabang ini pada jam dan jenis pesanan yang sama (90 hari terakhir)." },
  { value: "bundle", label: "Paket hemat", hint: "Untuk paket yang Anda buat di bagian Paket hemat di bawah: menawarkan paket bila keranjang sudah berisi semua itemnya dan harga paket lebih murah. Hanya di tingkat Aktif." },
  { value: "upsize", label: "Naik ukuran atau tingkat", hint: "Untuk menu di keranjang yang punya grup pilihan wajib bernama ukuran, size, porsi, tingkat, atau level: menawarkan satu tingkat di atasnya dengan selisih harga dari menu. Hanya di tingkat Aktif." },
  { value: "threshold", label: "Dorongan ke ambang", hint: "Hanya muncul bila ambang dan hadiah di bawah sudah diisi. Hanya di tingkat Aktif." },
  { value: "headcount", label: "Tanya jumlah orang", hint: "Satu pertanyaan «Untuk berapa orang?» sekali per percakapan. Jawabannya hanya mengusulkan tambahan porsi; keranjang tidak berubah tanpa persetujuan tamu. Hanya di tingkat Aktif dan hanya di web." },
  { value: "favourite", label: "Menu favorit", hint: "Menu yang tamu ini pesan sedikitnya dua kali di cabang ini dalam 180 hari terakhir. Hanya untuk tamu yang nomornya sudah dibuktikan dengan kode WhatsApp; tamu yang hanya mengetik nomor tidak mendapat tawaran ini. Hanya di tingkat Aktif." },
  { value: "newdish", label: "Coba menu baru", hint: "Menu yang ditambahkan dalam 30 hari terakhir, setelah pesanan pertama tamu, dan belum pernah dipesan tamu itu. Hanya untuk tamu yang nomornya sudah dibuktikan dengan kode WhatsApp. Hanya di tingkat Aktif." },
];

/** The random split that proves the offers work: Kak Servi's guests are drawn once into three groups (ROB-06a). */
const SPLITS: { value: SplitKey; label: string; hint: string }[] = [
  { value: "none", label: "Tidak dibagi", hint: "Semua tamu mendapat tawaran penuh." },
  { value: "proof", label: "Masa pembuktian", hint: "Separuh tamu tidak melihat Kak Servi sama sekali sebagai pembanding. Separuh lainnya dibagi rata: tawaran inti dan tawaran penuh." },
  { value: "steady", label: "Pembanding tetap", hint: "Satu dari sepuluh tamu tetap menjadi pembanding. Sisanya dibagi rata: tawaran inti dan tawaran penuh." },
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

  const currentSplit = splitKeyOf(settings.arms);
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
            <legend>Pembuktian dengan pembagian acak</legend>
            {SPLITS.map((split) => (
              <label key={split.value} className="summary-switch">
                <input type="radio" name="split" value={split.value} defaultChecked={currentSplit === split.value} disabled={!wholeMerchant} />
                <span>
                  {split.label}. {split.hint}
                </span>
              </label>
            ))}
            {currentSplit === "custom" && (
              <p role="status">
                Kustom: pembanding {settings.arms.control}%, inti {settings.arms.core}%, penuh {settings.arms.full}%. Pembagian ini berlaku dan tidak berubah kecuali Anda memilih salah satu di atas lalu menyimpan.
              </p>
            )}
            <p className="admin-muted">
              Tiap tamu dibagi sekali dan tetap di kelompoknya pada kunjungan berikutnya. Tawaran inti hanya pelengkap, sering dipesan bareng, dan konteks jam. Pembagian tidak berlaku selama tingkat tawaran Mati.
            </p>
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
            <legend>Ambang untuk dorongan hadiah</legend>
            <ActionField name="thresholdRupiah" label="Ambang belanja (Rp)" hint="Rupiah utuh, 1.000 sampai 5.000.000. Contoh: 100000." inputMode="numeric" autoComplete="off" defaultValue={settings.threshold?.rupiah ?? ""} disabled={!wholeMerchant} />
            <ActionField name="thresholdReward" label="Hadiah (singkat)" hint="Apa yang didapat tamu, sampai 60 huruf. Contoh: gratis es teh." maxLength={60} autoComplete="off" defaultValue={settings.threshold?.reward ?? ""} disabled={!wholeMerchant} />
            <p className="admin-muted">
              Tamu melihat «Tambah Rp X lagi, dapat (hadiah)» bila belanjanya sudah dekat ambang (selisih kurang dari 30 persen) dan belum melewatinya. Kosongkan keduanya untuk mematikan dorongan ini. Kak Servi hanya menyebut hadiah ini; pemberiannya Anda atur sendiri di kasir atau promo.
            </p>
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
      <section className="crm-card crm-section crm-rise" aria-labelledby="robot-wa">
        <h2 id="robot-wa">Di WhatsApp</h2>
        <p className="admin-muted">
          Menyalakan ini mengubah pesan yang diterima tamu: sapaan menyebut nama Kak Servi sebagai asisten AI, dan di bawah ringkasan pesanan bisa muncul satu tawaran yang dijawab dengan YA atau TIDAK. BENAR, GANTI, TAMBAH, dan STAF bekerja seperti biasa. Aturan di atas berlaku sama: tingkat, cara, kategori, dan pembagian acak. Tanpa pertanyaan jumlah orang. Mati sampai Anda menyalakannya.
        </p>
        <ActionForm action={saveWaKakServiAction.bind(null, slug)} className="summary-form" aria-label="Kak Servi di WhatsApp">
          <label className="summary-switch">
            <input type="checkbox" name="waEnabled" defaultChecked={settings.waEnabled} disabled={!wholeMerchant} />
            <span>Kak Servi menyapa dan menawarkan di WhatsApp</span>
          </label>
          {wholeMerchant && (
            <div className="reports-actions">
              <SubmitButton>Simpan</SubmitButton>
            </div>
          )}
        </ActionForm>
      </section>
      <BundlesSection slug={slug} merchantId={access.merchantId} canEdit={wholeMerchant} />
    </>
  );
}

import { distinctStoreNames } from "@/lib/stores/names";
import Link from "next/link";
import type { CSSProperties } from "react";
import { ImageIcon, Layers, LayoutTemplate, Palette, Store, Trash2 } from "lucide-react";
import { ThemePanel } from "@/components/admin/ThemePanel";
import { getThemeEditor } from "@/server/brand/theme";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { BrandForm } from "@/components/admin/BrandForm";
import { BrandImageField } from "@/components/admin/BrandImageField";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { listBrands, storeBrandIds, type Brand } from "@/server/brand/brand";
import { RECEIPT_LOGO_WIDTH } from "@/server/brand/images";
import { getDb } from "@/server/db/client";
import { getObjectStorage } from "@/server/storage/object-storage";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { brandImageAction, createBrandAction, deleteBrandAction, saveBrandAction, storeBrandsAction, storeCoverAction, themeAction } from "./actions";
import { PermissionNotice } from "@/components/admin/PermissionNotice";

export const metadata = { title: "Brand · Servana Studio" };

export default async function BrandPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ brand?: string | string[] }>;
}) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const canBrand = hasPermission(access, "brand.manage");
  const canStore = hasPermission(access, "store.write");
  const canRequestAccess = hasPermission(access, "store.read") && !canBrand;

  if (!canBrand && !hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat brand {access.merchantName}.</p>;
  }
  const db = getDb();
  const [brands, stores, restricted, footer, pairing] = await Promise.all([
    listBrands(db, access.merchantId),
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
    db.selectFrom("merchant_settings").select("receipt_footer").where("merchant_id", "=", access.merchantId).executeTakeFirst(),
    storeBrandIds(db, access.merchantId),
  ]);
  if (!brands.length) return <p className="admin-error">Merchant tidak ditemukan.</p>;
  const base = `/admin/m/${slug}/brand`;
  const requested = (await searchParams).brand;
  const brand = requested === undefined ? brands[0] : brands.find((b) => b.brandId !== null && b.brandId === requested);
  if (!brand) {
    return (
      <p className="admin-error">
        Brand ini tidak ditemukan. <Link href={base}>Buka brand utama</Link>.
      </p>
    );
  }
  const themeEditor = await getThemeEditor(db, { merchantId: access.merchantId, membershipId: access.membershipId }, brand.brandId);
  const editable = canBrand && !restricted;
  const uploads = getObjectStorage() !== null;
  const imageAction = brandImageAction.bind(null, slug);
  const imageFields = (slot: string) => ({ slot, brandId: brand.brandId ?? "" });
  const href = (b: Brand) => (b.brandId ? `${base}?brand=${b.brandId}` : base);
  const brandOfStore = (storeId: string) => pairing.get(storeId) ?? null;
  const storeNames = distinctStoreNames(stores);
  const storesOf = (b: Brand) => stores.filter((store) => brandOfStore(store.id) === b.brandId);
  const isMain = brand.brandId === null;
  const several = brands.length > 1;
  const wornBy = storesOf(brand);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">{isMain ? (several ? "Brand utama" : "Brand") : "Brand"}</p>
        <h1>Identitas {brand.name}</h1>
        <p>
          {!several
            ? "Nama, logo, warna dan font ini tampil di Servana Order, Studio, Servana Counter dan struk."
            : isMain
              ? "Tampil di Studio, dan di Servana Order, Servana Counter dan struk untuk toko yang tidak dipasangkan ke brand lain."
              : `Tampil di Servana Order, Servana Counter dan struk untuk toko yang memakai ${brand.name}.`}
        </p>
      </header>

      {restricted && canBrand && (
        <p className="studio-notice" data-tone="warning">
          Akun Anda hanya mengelola toko tertentu. Brand berlaku untuk semua toko, jadi hanya foto sampul toko Anda yang bisa diubah di sini.
        </p>
      )}

      {!editable && canRequestAccess && (
        <PermissionNotice label="Ubah brand" />
      )}

      <section className="studio-section" aria-labelledby="judul-daftar-brand">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Layers size={20} />
          </span>
          <div>
            <h2 id="judul-daftar-brand">Brand merchant</h2>
            <p>
              Satu merchant bisa punya beberapa brand, masing-masing dengan nama, logo dan warnanya sendiri. Tiap toko memakai satu brand; toko yang
              belum dipasangkan memakai brand utama.
            </p>
          </div>
        </header>
        <nav aria-label="Pilih brand yang diubah">
          <ul className="studio-brand-list">
            {brands.map((b) => (
              <li key={b.brandId ?? "main"}>
                <Link
                  href={href(b)}
                  className="studio-brand-link"
                  aria-current={b === brand ? "page" : undefined}
                  style={{ "--swatch": b.colors.primary } as CSSProperties}
                >
                  <span className="studio-brand-swatch" aria-hidden="true" />
                  <span>
                    <strong>{b.name}</strong>
                    <small>
                      {b.brandId === null ? "Brand utama · " : ""}
                      {/* Every store of the merchant, the same set a delete checks. */}
                      {[...pairing.values()].filter((brandId) => brandId === b.brandId).length} toko
                    </small>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {editable && (
          <ActionForm action={createBrandAction.bind(null, slug)} className="admin-form studio-inline-form" aria-label="Tambah brand" announceSaved={false}>
            <label className="studio-brand-new">
              Brand baru
              <input name="brandName" maxLength={60} required placeholder="Nama brand" autoComplete="off" />
            </label>
            <SubmitButton variant="quiet">Tambah brand</SubmitButton>
          </ActionForm>
        )}
      </section>

      <section className="studio-section" aria-labelledby="judul-logo">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <ImageIcon size={20} />
          </span>
          <div>
            <h2 id="judul-logo">Logo {brand.name}</h2>
            <p>PNG dengan latar transparan paling bagus. Kami hanya merapikan tepi dan ukurannya, tidak menggambar ulang.</p>
          </div>
        </header>
        {!uploads && <p className="studio-notice">Upload gambar belum diaktifkan di server ini.</p>}
        <div className="studio-image-grid">
          <BrandImageField
            key={`logo:${brand.brandId}:${brand.logoUrl}`}
            action={imageAction}
            fields={imageFields("logo")}
            title="Logo utama"
            hint={isMain ? "Tampil di kepala menu tamu dan Studio. Paling lebar 800 px." : "Tampil di kepala menu tamu. Paling lebar 800 px."}
            currentUrl={brand.logoUrl}
            shape="wide"
            disabled={!editable || !uploads}
          />
          <BrandImageField
            key={`mark:${brand.brandId}:${brand.markUrl}`}
            action={imageAction}
            fields={imageFields("mark")}
            title="Ikon persegi"
            hint="Untuk ikon tab browser, Counter, pilihan brand, dan tempat yang sempit."
            currentUrl={brand.markUrl}
            shape="square"
            disabled={!editable || !uploads}
          />
          <BrandImageField
            key={`receipt:${brand.brandId}:${brand.receiptLogoUrl}`}
            action={imageAction}
            fields={imageFields("receipt")}
            title="Logo struk"
            hint={`Diubah jadi hitam-putih selebar ${RECEIPT_LOGO_WIDTH} titik supaya tajam di printer thermal.`}
            currentUrl={brand.receiptLogoUrl}
            shape="receipt"
            disabled={!editable || !uploads}
          />
        </div>
      </section>

      <section className="studio-section" aria-labelledby="judul-brand">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Palette size={20} />
          </span>
          <div>
            <h2 id="judul-brand">Nama, warna dan font</h2>
            <p>Lihat hasilnya langsung di pratinjau. Warna yang kurang kontras otomatis disesuaikan supaya teks tetap terbaca.</p>
          </div>
        </header>
        <BrandForm
          key={`${brand.brandId}:${brand.version}`}
          action={saveBrandAction.bind(null, slug)}
          disabled={!editable}
          brandId={brand.brandId}
          initial={{
            brandName: brand.customName ?? "",
            merchantName: access.merchantName,
            tagline: brand.tagline ?? "",
            primaryColor: brand.colors.primary,
            secondaryColor: brand.colors.secondary,
            accentColor: brand.colors.accent,
            displayFont: brand.displayFont,
            guestSalutation: brand.guestSalutation ?? "",
            receiptHeader: brand.receiptHeader ?? "",
            receiptFooter: footer?.receipt_footer ?? "",
            instagram: brand.instagram ? `@${brand.instagram}` : "",
            tiktok: brand.tiktok ? `@${brand.tiktok}` : "",
            whatsapp: brand.whatsapp ? `0${brand.whatsapp.slice(2)}` : "",
            websiteUrl: brand.websiteUrl ?? "",
            mapsUrl: brand.mapsUrl ?? "",
            logoUrl: brand.logoUrl,
            receiptLogoUrl: brand.receiptLogoUrl,
            version: brand.version,
          }}
        />
      </section>

      <section className="studio-section" aria-labelledby="judul-tema">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <LayoutTemplate size={20} />
          </span>
          <div>
            <h2 id="judul-tema">Template tampilan</h2>
            <p>Susunan menu tamu. Warna dan font pilihan Anda tetap dipakai.</p>
          </div>
        </header>
        {themeEditor && themeEditor.version > 0 ? (
          <ThemePanel
            key={`${brand.brandId}:${themeEditor.version}`}
            action={themeAction.bind(null, slug)}
            brandId={brand.brandId}
            version={themeEditor.version}
            live={themeEditor.live}
            draft={themeEditor.draft}
            canRevertUntil={themeEditor.canRevertUntil ? themeEditor.canRevertUntil.toISOString() : null}
            updateAvailable={themeEditor.updateAvailable}
            disabled={!editable}
          />
        ) : (
          <p className="studio-notice">Simpan nama, warna dan font brand dulu. Setelah itu template bisa dipilih.</p>
        )}
        <h3 className="studio-theme__where">Berlaku di</h3>
        <ul className="studio-theme__where-list">
          <li>Servana Order: menu, keranjang dan status pesanan.</li>
          <li>Studio: tombol, tautan dan tanda aktif mengikuti warna brand.</li>
          <li>Layar dapur: permukaan gelap dari warna brand.</li>
          <li>Servana Counter dan struk digital: warna brand.</li>
          <li>Struk printer thermal tetap hitam-putih. Warna status (berhasil, peringatan, gagal) tidak mengikuti brand.</li>
        </ul>
      </section>

      {several && (
        <section className="studio-section" aria-labelledby="judul-toko-brand">
          <header>
            <span className="studio-icon-tile" aria-hidden="true">
              <Store size={20} />
            </span>
            <div>
              <h2 id="judul-toko-brand">Toko per brand</h2>
              <p>Tamu dan Servana Counter di toko itu melihat nama, logo dan warna brand yang dipilih di sini.</p>
            </div>
          </header>
          <ActionForm action={storeBrandsAction.bind(null, slug)} className="admin-form studio-store-brands" aria-label="Toko per brand">
            {stores.map((store) => (
              <label key={store.id} className="studio-store-brand">
                <span>
                  <strong>{storeNames.get(store.id)}</strong>
                  {!store.isActive && <small>Nonaktif</small>}
                </span>
                <select name={`store:${store.id}`} defaultValue={brandOfStore(store.id) ?? "main"} disabled={!editable}>
                  {brands.map((b) => (
                    <option key={b.brandId ?? "main"} value={b.brandId ?? "main"}>
                      {b.brandId === null ? `${b.name} (utama)` : b.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {editable && (
              <div className="studio-form-actions">
                <SubmitButton>Simpan brand toko</SubmitButton>
              </div>
            )}
          </ActionForm>
        </section>
      )}

      <section className="studio-section" aria-labelledby="judul-sampul">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Store size={20} />
          </span>
          <div>
            <h2 id="judul-sampul">Foto sampul per toko</h2>
            <p>
              Tampil di atas menu tamu. Pakai foto asli toko atau hidangan. Toko tanpa foto sampul memakai warna brand. Alamat dan telepon diatur di{" "}
              <Link href={`/admin/m/${slug}/stores`}>Toko</Link>.
            </p>
          </div>
        </header>
        <div className="studio-image-grid studio-image-grid-wide">
          {stores.map((store) => (
            <BrandImageField
              key={`${store.id}:${store.coverUrl}`}
              action={storeCoverAction.bind(null, slug)}
              fields={{ storeId: store.id }}
              title={store.name}
              hint="Dipotong 16:9 di sekitar bagian paling menarik."
              currentUrl={store.coverUrl}
              shape="cover"
              disabled={!canStore || !uploads}
            />
          ))}
        </div>
      </section>

      {!isMain && editable && (
        <section className="studio-section" aria-labelledby="judul-hapus-brand">
          <header>
            <span className="studio-icon-tile" aria-hidden="true">
              <Trash2 size={20} />
            </span>
            <div>
              <h2 id="judul-hapus-brand">Hapus {brand.name}</h2>
              <p>
                {wornBy.length
                  ? `Masih dipakai ${wornBy.map((store) => store.name).join(", ")}. Pindahkan toko itu ke brand lain di "Toko per brand" sebelum menghapus.`
                  : "Logo dan warnanya ikut terhapus. Toko tidak ada yang memakai brand ini."}
              </p>
            </div>
          </header>
          <ActionForm
            action={deleteBrandAction.bind(null, slug)}
            className="admin-form studio-inline-form"
            confirm={`Hapus brand ${brand.name}? Logo dan warnanya tidak bisa dikembalikan.`}
            aria-label={`Hapus brand ${brand.name}`}
            announceSaved={false}
          >
            <input type="hidden" name="brandId" value={brand.brandId ?? ""} />
            <SubmitButton variant="danger">Hapus brand</SubmitButton>
          </ActionForm>
        </section>
      )}
    </>
  );
}

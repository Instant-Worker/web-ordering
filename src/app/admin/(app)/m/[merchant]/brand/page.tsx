import Link from "next/link";
import { ImageIcon, Palette, Store } from "lucide-react";
import { BrandForm } from "@/components/admin/BrandForm";
import { BrandImageField } from "@/components/admin/BrandImageField";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getBrand } from "@/server/brand/brand";
import { RECEIPT_LOGO_WIDTH } from "@/server/brand/images";
import { getDb } from "@/server/db/client";
import { getObjectStorage } from "@/server/storage/object-storage";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { brandImageAction, saveBrandAction, storeCoverAction } from "./actions";

export const metadata = { title: "Brand · Servana Studio" };

export default async function BrandPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const canBrand = hasPermission(access, "brand.manage");
  const canStore = hasPermission(access, "store.write");
  if (!canBrand && !hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat brand {access.merchantName}.</p>;
  }
  const db = getDb();
  const [brand, stores, restricted, footer] = await Promise.all([
    getBrand(db, access.merchantId),
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
    db.selectFrom("merchant_settings").select("receipt_footer").where("merchant_id", "=", access.merchantId).executeTakeFirst(),
  ]);
  if (!brand) return <p className="admin-error">Merchant tidak ditemukan.</p>;
  const editable = canBrand && !restricted;
  const uploads = getObjectStorage() !== null;
  const imageAction = brandImageAction.bind(null, slug);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Brand</p>
        <h1>Identitas {brand.name}</h1>
        <p>Nama, logo, warna dan font ini tampil di Servana Order, Studio, Servana Counter dan struk.</p>
      </header>

      {restricted && canBrand && (
        <p className="studio-notice" data-tone="warning">
          Akun Anda hanya mengelola toko tertentu. Brand berlaku untuk semua toko, jadi hanya foto sampul toko Anda yang bisa diubah di sini.
        </p>
      )}

      <section className="studio-section" aria-labelledby="judul-logo">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <ImageIcon size={20} />
          </span>
          <div>
            <h2 id="judul-logo">Logo</h2>
            <p>PNG dengan latar transparan paling bagus. Kami hanya merapikan tepi dan ukurannya, tidak menggambar ulang.</p>
          </div>
        </header>
        {!uploads && <p className="studio-notice">Upload gambar belum diaktifkan di server ini.</p>}
        <div className="studio-image-grid">
          <BrandImageField
            key={`logo:${brand.logoUrl}`}
            action={imageAction}
            fields={{ slot: "logo" }}
            title="Logo utama"
            hint="Tampil di kepala menu tamu dan Studio. Paling lebar 800 px."
            currentUrl={brand.logoUrl}
            shape="wide"
            disabled={!editable || !uploads}
          />
          <BrandImageField
            key={`mark:${brand.markUrl}`}
            action={imageAction}
            fields={{ slot: "mark" }}
            title="Ikon persegi"
            hint="Untuk ikon tab browser, Counter, dan tempat yang sempit."
            currentUrl={brand.markUrl}
            shape="square"
            disabled={!editable || !uploads}
          />
          <BrandImageField
            key={`receipt:${brand.receiptLogoUrl}`}
            action={imageAction}
            fields={{ slot: "receipt" }}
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
          key={brand.version}
          action={saveBrandAction.bind(null, slug)}
          disabled={!editable}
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
    </>
  );
}

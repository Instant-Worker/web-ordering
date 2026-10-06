import Link from "next/link";
import { ReceiptPreviewStore } from "@/components/admin/ReceiptPreviewStore";
import { ReceiptTemplateEditor } from "@/components/admin/ReceiptTemplateEditor";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { listBrands, storeBrandIds } from "@/server/brand/brand";
import { getDb } from "@/server/db/client";
import { receiptPreviewTarget, receiptSample } from "@/server/receipts/sample";
import { brandLogoRaster, getReceiptTemplate, uploadedRasters } from "@/server/receipts/template";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { saveReceiptTemplateAction, uploadReceiptImageAction } from "./actions";

export const metadata = { title: "Struk · Servana Studio" };

export default async function ReceiptPage({
  params,
  searchParams,
}: {
  params: Promise<{ merchant: string }>;
  searchParams: Promise<{ store?: string | string[] }>;
}) {
  const { merchant: slug } = await params;
  const { user, access } = await requireMerchant(slug);
  const canBrand = hasPermission(access, "brand.manage");
  if (!canBrand && !hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat tampilan struk {access.merchantName}.</p>;
  }
  const db = getDb();
  const [template, brands, pairing, stores, restricted, footer] = await Promise.all([
    getReceiptTemplate(db, access.merchantId),
    listBrands(db, access.merchantId),
    storeBrandIds(db, access.merchantId),
    listStores(db, access.merchantId, access.membershipId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
    db.selectFrom("merchant_settings").select("receipt_footer").where("merchant_id", "=", access.merchantId).executeTakeFirst(),
  ]);
  const requested = (await searchParams).store;
  // The preview shows one store's receipt in the brand that store wears (ADR-049).
  const target = receiptPreviewTarget(stores, brands, pairing, typeof requested === "string" ? requested : undefined);
  if (!target) {
    return (
      <p className="admin-error">
        Toko ini tidak ditemukan. <Link href={`/admin/m/${slug}/receipt`}>Buka pratinjau toko pertama</Link>.
      </p>
    );
  }
  const { store, brand } = target;
  const [brandLogo, uploads, sample] = await Promise.all([
    // Converts a logo uploaded before receipt templates existed, once; printing then finds it kept.
    brandLogoRaster(db, access.merchantId, brand?.receiptLogoUrl ?? null),
    uploadedRasters(
      db,
      access.merchantId,
      template.blocks.flatMap((b) => (b.type === "image" && b.imageId ? [b.imageId] : [])),
    ),
    receiptSample(
      db,
      access.merchantId,
      brand,
      store ? { name: store.name, address: store.address, phone: store.phone, footer: footer?.receipt_footer ?? null } : null,
      user.fullName,
    ),
  ]);
  const canEdit = canBrand && !restricted;
  const brandHref = brand?.brandId ? `/admin/m/${slug}/brand?brand=${brand.brandId}` : `/admin/m/${slug}/brand`;

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Struk</p>
        <h1>Tampilan struk pelanggan</h1>
        <p>
          Susun kepala, isi dan catatan kaki struk untuk semua toko. Logo, teks kepala dan media sosial diambil dari{" "}
          <Link href={`/admin/m/${slug}/brand`}>Brand</Link> yang dipakai tiap toko.
        </p>
      </header>
      {restricted && canBrand && (
        <p className="studio-notice" data-tone="warning">
          Akun Anda hanya mengelola toko tertentu. Struk berlaku untuk semua toko, jadi hanya bisa dilihat di sini.
        </p>
      )}
      {store && stores.length > 1 && <ReceiptPreviewStore stores={stores.map((s) => ({ id: s.id, name: s.name }))} current={store.id} />}
      {store && (
        <p className="studio-muted" role="status">
          {brand ? (
            <>
              Pratinjau memakai struk {store.name} dengan brand <Link href={brandHref}>{brand.name}</Link>.
            </>
          ) : (
            <>
              Pratinjau memakai struk {store.name}. Brand utama belum diisi, jadi struk tampil tanpa nama brand.{" "}
              <Link href={brandHref}>Isi Brand</Link>.
            </>
          )}
        </p>
      )}
      <ReceiptTemplateEditor
        initialBlocks={template.blocks}
        version={template.version}
        custom={template.custom}
        canEdit={canEdit}
        brandLogo={brandLogo}
        uploads={Object.fromEntries(uploads)}
        sample={sample}
        timeZone={store?.timezone ?? "Asia/Jakarta"}
        saveAction={saveReceiptTemplateAction.bind(null, slug)}
        uploadAction={uploadReceiptImageAction.bind(null, slug)}
      />
    </>
  );
}

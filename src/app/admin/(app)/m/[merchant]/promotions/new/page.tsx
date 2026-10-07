import Link from "next/link";
import { PromotionForm } from "@/components/admin/PromotionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { promotionOptions } from "@/server/promotions/admin";
import { accessibleStoreIds } from "@/server/stores/access";
import { createPromotionAction } from "../actions";
import { KIND_LABELS } from "../labels";

export const metadata = { title: "Buat promo · Servana Studio" };

export default async function NewPromotionPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "promotion.manage")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur promo {access.merchantName}.</p>;
  }
  const db = getDb();
  const [options, restricted] = await Promise.all([promotionOptions(db, access.merchantId), accessibleStoreIds(db, access.merchantId, access.membershipId)]);
  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={`/admin/m/${slug}/promotions`}>Promo</Link> / <span>Buat promo</span>
      </nav>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Promo</p>
        <h1>Buat promo</h1>
        <p>Promo dipakai otomatis saat tamu memenuhi syaratnya, dan dihitung ulang oleh server sebelum pembayaran.</p>
      </header>
      <section className="studio-section">
        {restricted ? (
          <p className="admin-error">Akun Anda hanya mengelola toko tertentu, jadi tidak bisa membuat promo untuk semua toko.</p>
        ) : (
          <PromotionForm action={createPromotionAction.bind(null, slug)} options={options} kinds={KIND_LABELS} submitLabel="Buat promo" />
        )}
      </section>
    </>
  );
}

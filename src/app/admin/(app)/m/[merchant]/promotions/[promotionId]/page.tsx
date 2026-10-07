import Link from "next/link";
import { notFound } from "next/navigation";
import { PromotionForm } from "@/components/admin/PromotionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getPromotion, promotionOptions } from "@/server/promotions/admin";
import { accessibleStoreIds } from "@/server/stores/access";
import { updatePromotionAction } from "../actions";
import { KIND_LABELS } from "../labels";

export const metadata = { title: "Ubah promo · Servana Studio" };

export default async function EditPromotionPage({ params }: { params: Promise<{ merchant: string; promotionId: string }> }) {
  const { merchant: slug, promotionId } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "promotion.manage")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur promo {access.merchantName}.</p>;
  }
  const db = getDb();
  const [rule, options, restricted] = await Promise.all([
    getPromotion(db, access.merchantId, promotionId),
    promotionOptions(db, access.merchantId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  if (!rule) notFound();
  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={`/admin/m/${slug}/promotions`}>Promo</Link> / <span>{rule.name}</span>
      </nav>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Promo</p>
        <h1>{rule.name}</h1>
        <p>Perubahan berlaku untuk pesanan berikutnya. Pesanan yang sudah masuk tetap dengan potongannya.</p>
      </header>
      <section className="studio-section">
        {restricted ? (
          <p className="admin-error">Akun Anda hanya mengelola toko tertentu, jadi promo ini hanya bisa dilihat dari daftar promo.</p>
        ) : (
          <PromotionForm
            action={updatePromotionAction.bind(null, slug, rule.id)}
            rule={rule}
            options={options}
            kinds={KIND_LABELS}
            submitLabel={`Simpan ${rule.name}`}
          />
        )}
      </section>
    </>
  );
}

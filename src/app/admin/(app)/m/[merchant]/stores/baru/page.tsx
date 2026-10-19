import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ActionForm } from "@/components/admin/ActionForm";
import { NewBranchFields } from "@/components/admin/NewBranchFields";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { COPY_GROUP_INFO, copyGroupBlocked, splitCopyGroups } from "@/server/stores/duplicate";
import { listStoreQr } from "@/server/stores/tables";
import { createBranchAction } from "../actions";
import "@/app/admin/cabang.css";

export const metadata = { title: "Cabang baru · Servana Studio" };

export default async function NewBranchPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  const db = getDb();
  const restricted = await accessibleStoreIds(db, access.merchantId, access.membershipId);
  if (!hasPermission(access, "store.write") || restricted) {
    return (
      <p className="admin-error">
        Hanya pemilik atau staf yang mengelola semua cabang yang bisa menambah cabang. <Link href={`/admin/m/${slug}/stores`}>Kembali ke daftar cabang</Link>
      </p>
    );
  }
  const [stores, qr] = await Promise.all([listStores(db, access.merchantId, access.membershipId), listStoreQr(db, access.merchantId, access.membershipId)]);
  const sources = stores
    .filter((store) => store.isActive)
    .map((store) => {
      const ways = qr.find((entry) => entry.id === store.id);
      return { id: store.id, name: store.name, timezone: store.timezone, dineIn: ways?.dineIn ?? false, takeaway: ways?.takeaway ?? false };
    });

  // The form names exactly what the create will copy for this account (review of #202).
  const can = (code: string) => hasPermission(access, code);
  const split = splitCopyGroups(can);
  const scope = {
    copied: split.copied.map((g) => COPY_GROUP_INFO[g].label),
    skipped: split.skipped.map((g) => ({ label: COPY_GROUP_INFO[g].label, reason: copyGroupBlocked(g, can) ?? "" })),
  };

  return (
    <div className="cabang-new">
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={`/admin/m/${slug}/stores`}>Cabang</Link> / <span>Cabang baru</span>
      </nav>
      <header className="studio-page-head">
        <h1>Cabang baru</h1>
      </header>
      <ActionForm action={createBranchAction.bind(null, slug)} className="admin-form cabang-new-form" aria-label="Cabang baru">
        {/* A new key each time the page opens: a second submit of this form returns the first store. */}
        <NewBranchFields sources={sources} creationKey={randomUUID()} scope={scope} />
      </ActionForm>
    </div>
  );
}

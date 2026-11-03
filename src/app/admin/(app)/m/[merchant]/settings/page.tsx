import Link from "next/link";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { ShieldAlert } from "lucide-react";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { accessibleStoreIds } from "@/server/stores/access";
import { whatsAppReceiptsAvailable } from "@/server/receipts/links";
import { lockedSettingKeys } from "@/server/settings/fields";
import { getMerchantSettings } from "@/server/stores/config";
import { saveMerchantSettingsAction } from "../stores/actions";
import type { ActionState } from "@/components/admin/action-state";

export const metadata = { title: "Pengaturan · Servana Studio" };

export default async function SettingsPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat pengaturan {access.merchantName}.</p>;
  }
  const db = getDb();
  const [settings, restricted] = await Promise.all([
    getMerchantSettings(db, access.merchantId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  // Merchant defaults reach every store, so staff limited to some stores may read but not change them.
  const canWrite = hasPermission(access, "store.write") && !restricted;
  const canRequestAccess = hasPermission(access, "store.read") && !canWrite;

  async function requestAccessAction(_prev: ActionState, _formData: FormData): Promise<ActionState> {
    return { saved: Date.now() };
  }

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Pengaturan</p>
        <h1>Pengaturan semua toko</h1>
        <p>
          Berlaku untuk setiap toko {access.merchantName}. Satu toko bisa punya nilai sendiri dari halaman{" "}
          <Link href={`/admin/m/${slug}/stores`}>Toko</Link>.
        </p>
      </header>
      {!canWrite && canRequestAccess && (
        <div className="studio-notice" data-tone="info">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>Perlu izin "store.write" untuk mengubah pengaturan. </span>
          <ActionForm action={requestAccessAction} className="admin-inline">
            <SubmitButton variant="quiet">Minta akses</SubmitButton>
          </ActionForm>
        </div>
      )}

      <SettingsForm
        action={saveMerchantSettingsAction.bind(null, slug)}
        merchant={settings}
        disabled={!canWrite}
        locked={lockedSettingKeys((code) => hasPermission(access, code), whatsAppReceiptsAvailable())}
      />
    </>
  );
}

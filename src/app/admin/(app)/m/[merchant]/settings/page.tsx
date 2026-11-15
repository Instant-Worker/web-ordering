import Link from "next/link";
import { SettingsForm } from "@/components/admin/SettingsForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { accessibleStoreIds } from "@/server/stores/access";
import { whatsAppReceiptsAvailable } from "@/server/receipts/links";
import { lockedSettingKeys } from "@/server/settings/fields";
import { getMerchantSettings } from "@/server/stores/config";
import { agentState } from "@/server/agent/access";
import { getEffectiveSetting } from "@/server/platform/settings";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { agentSwitchAction, saveMerchantSettingsAction } from "../stores/actions";
import { PermissionNotice } from "@/components/admin/PermissionNotice";

export const metadata = { title: "Pengaturan · Servana Studio" };

export default async function SettingsPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "store.read")) {
    return <p className="admin-error">Akun Anda tidak punya izin melihat pengaturan {access.merchantName}.</p>;
  }
  const db = getDb();
  const [settings, restricted, agent, studioOn, platform] = await Promise.all([
    getMerchantSettings(db, access.merchantId),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
    agentState(slug),
    db.selectFrom("merchants").select("agent_studio_enabled").where("id", "=", access.merchantId).executeTakeFirst(),
    platformLimits(db),
  ]);
  const agentOn = studioOn?.agent_studio_enabled ?? true;
  // Merchant defaults reach every store, so staff limited to some stores may read but not change them.
  const canWrite = hasPermission(access, "store.write") && !restricted;
  const canRequestAccess = hasPermission(access, "store.read") && !canWrite;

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
        <PermissionNotice label="Ubah pengaturan toko" />
      )}

      <section className="studio-section" aria-labelledby="platform-limits-title">
        <h2 id="platform-limits-title">Batas dari Servana</h2>
        <p>Batas ini berlaku untuk semua merchant dan diatur oleh Servana. Anda hanya bisa melihatnya. Hubungi Servana bila perlu diubah.</p>
        <dl className="studio-limits">
          <div>
            <dt>Struk lewat email</dt>
            <dd>{platform.receipts ? "Aktif di platform." : "Dimatikan oleh Servana: saklar “Kirim struk lewat email” di bawah belum mengirim apa pun."}</dd>
          </div>
          <div>
            <dt>Email per hari untuk seluruh platform</dt>
            <dd>{platform.emailLimit.toLocaleString("id-ID")}, dengan {platform.emailReserve.toLocaleString("id-ID")} disisihkan untuk struk</dd>
          </div>
          <div>
            <dt>Panggilan AI Studio per hari</dt>
            <dd>{platform.aiLimit.toLocaleString("id-ID")}</dd>
          </div>
          {agent.enabled || agent.reason !== "not_in_plan" ? (
            <div>
              <dt>Pertanyaan ke asisten per hari</dt>
              <dd>{platform.agentLimit.toLocaleString("id-ID")}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      {agent.enabled || agent.reason !== "not_in_plan" ? (
        <section className="studio-section" aria-labelledby="agent-switch-title">
          <h2 id="agent-switch-title">Asisten (agent)</h2>
          <p>
            {agent.enabled
              ? "Asisten aktif. Staf yang punya izin laporan bisa bertanya dari tombol di pojok layar."
              : agent.reason === "admin_off"
                ? "Asisten dimatikan oleh Servana untuk merchant ini. Hubungi Servana untuk menyalakannya."
                : "Asisten Anda matikan. Tombolnya tidak tampil untuk semua staf."}
          </p>
          {canWrite && (agent.enabled || agent.reason !== "admin_off") ? (
            <ActionForm action={agentSwitchAction.bind(null, slug, !agentOn)} announceSaved={false} className="platform-inline-form">
              <SubmitButton variant={agentOn ? "danger" : "primary"}>{agentOn ? "Matikan asisten" : "Nyalakan asisten"}</SubmitButton>
            </ActionForm>
          ) : null}
        </section>
      ) : null}

      <SettingsForm
        action={saveMerchantSettingsAction.bind(null, slug)}
        merchant={settings}
        disabled={!canWrite}
        locked={lockedSettingKeys((code) => hasPermission(access, code), whatsAppReceiptsAvailable())}
      />
    </>
  );
}

/** What Servana has set for every merchant (Servana Admin > Konfigurasi), as this merchant's Studio shows it read-only. */
async function platformLimits(db: ReturnType<typeof getDb>) {
  const [receipts, emailLimit, emailReserve, aiLimit, agentLimit] = await Promise.all([
    getEffectiveSetting(db, "email_receipts_enabled"),
    getEffectiveSetting(db, "email_daily_limit"),
    getEffectiveSetting(db, "email_receipt_reserve"),
    getEffectiveSetting(db, "ai_daily_limit_per_merchant"),
    getEffectiveSetting(db, "agent_daily_limit_per_merchant"),
  ]);
  return { receipts: receipts === 1, emailLimit, emailReserve: Math.min(emailReserve, emailLimit), aiLimit, agentLimit };
}

import { SlidersHorizontal } from "lucide-react";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { hasPlatformPermission } from "@/server/auth/platform-roles";
import { listSettings, settingsVisibleTo } from "@/server/platform/settings";
import { platformSettingAction } from "../actions";
import { formatDateTime } from "../format";

export const metadata = { title: "Pengaturan · Konsol platform" };

export default async function PlatformSettingsPage() {
  const admin = await requirePlatformPermission("platform.settings.manage");
  // The commission rate and its cap are for owner and finance; admin sees the quotas only (ADR-114).
  const canSeeRate = hasPlatformPermission(admin.platformRole, "platform.finance.read");
  const settings = settingsVisibleTo(await listSettings(getDb()), canSeeRate);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Pengaturan</h1>
        <p>Angka dasar untuk semua merchant. Kuota awal hanya dipakai merchant yang belum punya kuota bulan ini; kuota satu merchant diatur di halaman merchant itu. Perubahan tercatat di Aktivitas.</p>
      </header>

      <section className="studio-section" aria-labelledby="settings-title">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <SlidersHorizontal size={20} />
          </span>
          <div>
            <h2 id="settings-title">Angka dasar</h2>
            <p>Tombol Kembalikan memakai lagi angka bawaan.{canSeeRate && " Komisi hanya bisa diubah oleh owner."}</p>
          </div>
        </header>
        <ul className="platform-people">
          {settings.map((setting) => (
            <li key={setting.key}>
              <ActionForm action={platformSettingAction.bind(null, setting.key)} className="admin-form platform-stack">
                <ActionField
                  name="value"
                  label={setting.label}
                  hint={`Bawaan ${setting.percent ? `${setting.defaultShown}%` : setting.default.toLocaleString("id-ID")}${setting.changed && setting.updatedAt ? ` · diubah ${formatDateTime(setting.updatedAt)}` : ""}`}
                  inputMode={setting.percent ? "decimal" : "numeric"}
                  autoComplete="off"
                  defaultValue={setting.shown}
                />
                <span className="platform-actions">
                  <SubmitButton variant="quiet">Simpan</SubmitButton>
                  {setting.changed && (
                    <SubmitButton variant="quiet" name="intent" value="reset">
                      Kembalikan ke bawaan
                    </SubmitButton>
                  )}
                </span>
              </ActionForm>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

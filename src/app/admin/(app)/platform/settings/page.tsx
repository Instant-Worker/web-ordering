import { SlidersHorizontal } from "lucide-react";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { requireAnyPlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { hasPlatformPermission } from "@/server/auth/platform-roles";
import { listSettings, settingsFor } from "@/server/platform/settings";
import { platformSettingAction } from "../actions";
import { formatDateTime } from "../format";

export const metadata = { title: "Pengaturan · Konsol platform" };

export default async function PlatformSettingsPage() {
  const admin = await requireAnyPlatformPermission(["platform.settings.manage", "platform.finance.read"]);
  // The commission rate and its cap are for owner and finance; admin sees the quotas only; finance reads the commission terms only (ADR-114).
  const can = {
    manage: hasPlatformPermission(admin.platformRole, "platform.settings.manage"),
    seeRate: hasPlatformPermission(admin.platformRole, "platform.finance.read"),
    approve: hasPlatformPermission(admin.platformRole, "platform.finance.approve"),
  };
  const settings = settingsFor(await listSettings(getDb()), can);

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
            <p>{settings.some((setting) => setting.editable) && "Tombol Kembalikan memakai lagi angka bawaan."}{can.seeRate && " Komisi hanya bisa diubah oleh owner."}</p>
          </div>
        </header>
        <ul className="platform-people">
          {settings.map((setting) => (
            <li key={setting.key}>
              {!setting.editable ? (
                <p>
                  <strong>{setting.label}</strong>
                  <br />
                  <span>{setting.percent ? `${setting.shown}%` : setting.shown}</span>
                  <br />
                  <small className="admin-muted">Hanya dibaca. Bawaan {setting.percent ? `${setting.defaultShown}%` : setting.default.toLocaleString("id-ID")}.</small>
                </p>
              ) : (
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
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

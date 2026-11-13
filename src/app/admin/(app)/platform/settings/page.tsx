import { SlidersHorizontal } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listSettings } from "@/server/platform/settings";
import { platformSettingAction } from "../actions";
import { formatDateTime } from "../format";

export const metadata = { title: "Pengaturan · Konsol platform" };

export default async function PlatformSettingsPage() {
  await requirePlatformPermission("platform.settings.manage");
  const settings = await listSettings(getDb());

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Pengaturan</h1>
        <p>Angka dasar untuk semua merchant. Kuota awal hanya berlaku untuk merchant yang belum punya kuota bulan ini; kuota merchant tertentu diatur dari halaman merchant itu. Setiap perubahan tercatat di Aktivitas.</p>
      </header>

      <section className="studio-section" aria-labelledby="settings-title">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <SlidersHorizontal size={20} />
          </span>
          <div>
            <h2 id="settings-title">Angka dasar</h2>
            <p>Kosongkan lewat tombol Kembalikan untuk memakai angka bawaan. Komisi hanya bisa diubah oleh owner.</p>
          </div>
        </header>
        <ul className="platform-people">
          {settings.map((setting) => (
            <li key={setting.key}>
              <ActionForm action={platformSettingAction.bind(null, setting.key)} className="platform-inline-form">
                <label>
                  <span>{setting.label}</span>
                  <input name="value" inputMode="numeric" defaultValue={setting.value} aria-describedby={`${setting.key}-hint`} />
                </label>
                <span id={`${setting.key}-hint`} className="admin-muted">
                  Bawaan {setting.default.toLocaleString("id-ID")}
                  {setting.changed && setting.updatedAt ? ` · diubah ${formatDateTime(setting.updatedAt)}` : ""}
                </span>
                <SubmitButton variant="quiet">Simpan</SubmitButton>
                {setting.changed && (
                  <SubmitButton variant="quiet" name="intent" value="reset">
                    Kembalikan
                  </SubmitButton>
                )}
              </ActionForm>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

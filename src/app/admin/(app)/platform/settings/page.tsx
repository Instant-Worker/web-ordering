import { requireAnyPlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { hasPlatformPermission } from "@/server/auth/platform-roles";
import { waGuardConfig } from "@/server/crm/wa-guard";
import { listSettingHistory, listSettings, settingsFor, type SettingGroup } from "@/server/platform/settings";
import { ConfigForm, type ConfigRow } from "./ConfigForm";
import { formatDateTime } from "../format";

export const metadata = { title: "Konfigurasi · Konsol platform" };

const GROUPS: { id: SettingGroup; title: string; note: string }[] = [
  { id: "email", title: "Struk dan email", note: "Berlaku untuk seluruh platform. Setiap merchant masih punya saklar struk email sendiri di Studio." },
  { id: "ai", title: "AI", note: "Batas dan kuota awal untuk semua merchant. Kuota satu merchant diatur di halaman merchant itu." },
  { id: "agent", title: "Agen", note: "Batas bawaan untuk semua merchant." },
  { id: "kill", title: "Kill switch", note: "Menjeda pekerjaan latar di seluruh platform. Hanya owner yang bisa mengubahnya, dan alasan wajib ditulis." },
  { id: "komisi", title: "Komisi", note: "Syarat uang: hanya dilihat oleh peran yang boleh membaca tarif." },
];

const SOURCE: Record<"admin" | "deploy" | "default", string> = { admin: "Diubah admin", deploy: "Dari deploy", default: "Bawaan" };

/** Settings that stay in the deploy's environment: shown so people can see them, never edited here. Secrets are not listed. */
function deploySettings() {
  const guard = waGuardConfig();
  const env = process.env;
  const word = (value: string | undefined, fallback = "Bawaan kode") => value?.trim() || fallback;
  return [
    { group: "AI", rows: [["Model menu", word(env.AI_MENU_MODEL)], ["Model teks", word(env.AI_TEXT_MODEL)], ["Model order WhatsApp", word(env.AI_ORDER_MODEL, "Belum diisi")], ["Model agen", word(env.AI_AGENT_MODEL)]] },
    { group: "WhatsApp promo (ADR-071)", rows: [["Batas harian", `${guard.dailyLimit} pesan`], ["Jeda antar pesan", `${guard.gapSeconds[0]} sampai ${guard.gapSeconds[1]} detik`], ["Jam kirim", `${guard.hours[0]}.00 sampai ${guard.hours[1]}.00`], ["Masa pemanasan", guard.warmup.map((n) => `${n}`).join(", ") + " pesan per hari"]] },
    { group: "Infrastruktur", rows: [["Migrasi saat server mulai", env.MIGRATE_ON_START === "true" ? "Hidup" : "Mati"], ["Soket Counter", env.COUNTER_LIVE === "off" ? "Mati" : "Hidup"], ["Proxy tepercaya", word(env.TRUSTED_PROXY_HOPS, "1")]] },
  ];
}

export default async function PlatformSettingsPage() {
  const admin = await requireAnyPlatformPermission(["platform.settings.manage", "platform.finance.read"]);
  // The commission rate and its cap are for owner and finance; admin sees the rest; finance reads the commission terms only (ADR-114).
  const can = {
    manage: hasPlatformPermission(admin.platformRole, "platform.settings.manage"),
    seeRate: hasPlatformPermission(admin.platformRole, "platform.finance.read"),
    approve: hasPlatformPermission(admin.platformRole, "platform.finance.approve"),
    kill: hasPlatformPermission(admin.platformRole, "platform.roles.manage"),
  };
  const db = getDb();
  const settings = settingsFor(await listSettings(db), can);
  const history = new Map(await Promise.all(settings.filter((s) => s.changed).map(async (s) => [s.key, await listSettingHistory(db, s.key)] as const)));
  const groups = GROUPS.filter((group) => settings.some((setting) => setting.group === group.id));
  const rows: ConfigRow[] = settings.map((setting) => ({
    key: setting.key,
    group: setting.group,
    label: setting.label,
    initial: setting.switch ? String(setting.value) : setting.shown,
    defaultShown: setting.percent ? `${setting.defaultShown}%` : setting.switch ? (setting.risky ? (setting.default ? "jalan" : "dijeda") : setting.default ? "hidup" : "mati") : setting.default.toLocaleString("id-ID"),
    min: setting.percent ? setting.min / 100 : setting.min,
    max: setting.percent ? setting.max / 100 : setting.max,
    percent: setting.percent,
    switch: Boolean(setting.switch),
    risky: Boolean(setting.risky),
    editable: setting.editable,
    changed: setting.changed,
    source: SOURCE[setting.source],
    updatedAt: setting.updatedAt ? formatDateTime(setting.updatedAt) : null,
    history: (history.get(setting.key) ?? []).map((entry) => ({
      at: formatDateTime(entry.changed_at),
      by: entry.changed_by ?? "Sistem",
      from: entry.old_value === null ? "bawaan" : String(entry.old_value),
      to: entry.new_value === null ? "bawaan" : String(entry.new_value),
      reason: entry.reason,
    })),
  }));

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Konfigurasi</h1>
        <p>Pengaturan seluruh platform. Urutan nilai: yang diubah di sini, lalu yang diatur lewat deploy, lalu bawaan. Setiap perubahan tercatat di Aktivitas.</p>
        <nav aria-label="Kelompok konfigurasi">
          {groups.map((group) => (
            <a key={group.id} href={`#${group.id}`} className="admin-button admin-button-quiet">
              {group.title}
            </a>
          ))}
          {can.manage && (
            <a href="#deploy" className="admin-button admin-button-quiet">
              Diatur lewat deploy
            </a>
          )}
        </nav>
      </header>

      <ConfigForm groups={groups} rows={rows} />

      {can.manage && (
        <section id="deploy" className="studio-section" aria-labelledby="deploy-title">
          <header>
            <div>
              <h2 id="deploy-title">Diatur lewat deploy</h2>
              <p>Nilai ini diubah di server oleh operator, bukan di sini. Kunci dan sandi tidak ditampilkan.</p>
            </div>
          </header>
          {deploySettings().map((block) => (
            <div key={block.group}>
              <h3>{block.group}</h3>
              <dl>
                {block.rows.map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

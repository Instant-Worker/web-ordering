import { StudioNav, type StudioNavItem } from "@/components/admin/StudioNav";
import { hasPlatformPermission, type PlatformPermission } from "@/server/auth/platform-roles";
import { requirePlatformAdmin } from "@/server/auth/session";
import "./platform.css";

export const metadata = { title: "Konsol platform · Servana Studio" };

/** The platform console: every merchant, store and staff account, for Servana's own admins (ADR-033). */
export default async function PlatformLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const admin = await requirePlatformAdmin();
  const items: (StudioNavItem & { needs: PlatformPermission; or?: PlatformPermission })[] = [
    { href: "/admin/platform", label: "Dasbor", icon: "home", needs: "platform.dashboard.read" },
    { href: "/admin/platform/merchants", label: "Merchant & toko", icon: "merchants", needs: "platform.merchants.read" },
    { href: "/admin/platform/people", label: "Akun staf", icon: "people", needs: "platform.people.read" },
    { href: "/admin/platform/admins", label: "Admin platform", icon: "admins", needs: "platform.roles.manage" },
    { href: "/admin/platform/payments", label: "Pembayaran", icon: "payments", needs: "platform.payments.read" },
    { href: "/admin/platform/finance", label: "Keuangan", icon: "payments", needs: "platform.finance.read" },
    { href: "/admin/platform/settings", label: "Konfigurasi", icon: "settings", needs: "platform.settings.manage", or: "platform.finance.read" },
    { href: "/admin/platform/activity", label: "Aktivitas", icon: "activity", needs: "platform.activity.read" },
  ];
  return (
    <div className="studio-shell">
      <StudioNav merchantName="Servana" logoUrl={null} roleName="Konsol admin platform" items={items.filter((item) => hasPlatformPermission(admin.platformRole, item.needs) || (item.or && hasPlatformPermission(admin.platformRole, item.or))).map(({ href, label, icon }) => ({ href, label, icon }))} label="Bagian konsol platform" />
      <div>{children}</div>
    </div>
  );
}

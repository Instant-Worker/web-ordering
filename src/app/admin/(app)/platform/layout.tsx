import { StudioNav, type StudioNavItem } from "@/components/admin/StudioNav";
import { requirePlatformAdmin } from "@/server/auth/session";
import "./platform.css";

export const metadata = { title: "Konsol platform · Servana Studio" };

/** The platform console: every merchant, store and staff account, for Servana's own admins (ADR-033). */
export default async function PlatformLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await requirePlatformAdmin();
  const items: StudioNavItem[] = [
    { href: "/admin/platform", label: "Merchant & toko", icon: "merchants" },
    { href: "/admin/platform/people", label: "Akun staf", icon: "people" },
    { href: "/admin/platform/admins", label: "Admin platform", icon: "admins" },
    { href: "/admin/platform/activity", label: "Aktivitas", icon: "activity" },
  ];
  return (
    <div className="studio-shell">
      <StudioNav merchantName="Servana" logoUrl={null} roleName="Konsol admin platform" items={items} label="Bagian konsol platform" />
      <div>{children}</div>
    </div>
  );
}

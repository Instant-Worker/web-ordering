import { LeaveSaveNotice } from "@/components/admin/LeaveSaveNotice";
import { StudioTelemetry } from "@/components/admin/StudioTelemetry";
import { requireUser } from "@/server/auth/session";
import { logout } from "../actions";

export const dynamic = "force-dynamic";

export default async function AdminAppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await requireUser();

  return (
    <div className="admin-shell">
      <StudioTelemetry userId={user.userId} />
      <header className="admin-header">
        <a href="/admin" className="admin-brand">
          <span className="admin-brand-mark" aria-hidden="true">S</span>
          Servana Studio
        </a>
        <div className="admin-header-user">
          {user.isPlatformAdmin && (
            <a href="/admin/platform" className="admin-header-platform">
              Konsol platform
            </a>
          )}
          <span>{user.fullName}</span>
          <form action={logout}>
            <button type="submit" className="admin-button admin-button-quiet">
              Keluar
            </button>
          </form>
        </div>
      </header>
      <main className="admin-main">
        {/* Here rather than in a merchant's layout, so a notice survives going to the platform console (#257). */}
        <LeaveSaveNotice />
        {children}
      </main>
    </div>
  );
}

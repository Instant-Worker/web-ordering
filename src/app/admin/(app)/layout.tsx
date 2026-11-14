import { LeaveSaveNotice } from "@/components/admin/LeaveSaveNotice";
import { StudioTelemetry } from "@/components/admin/StudioTelemetry";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { PLATFORM_PATH_HEADER } from "@/lib/auth/platform-path";
import { getCurrentUser, loginRedirectPath } from "@/server/auth/session";
import { ServanaLogo } from "@/components/brand/ServanaLogo";
import { logout } from "../actions";

export const dynamic = "force-dynamic";

export default async function AdminAppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await getCurrentUser();
  if (!user) {
    // The platform console answers a signed-out visitor with a 404, like any other non-admin (#508).
    if ((await headers()).get(PLATFORM_PATH_HEADER)) notFound();
    redirect(await loginRedirectPath());
  }

  return (
    <div className="admin-shell">
      <StudioTelemetry userId={user.userId} />
      <header className="admin-header">
        <a href="/admin" className="admin-brand">
          <ServanaLogo height={28} />
          Studio
        </a>
        <div className="admin-header-user">
          {user.isPlatformAdmin && (
            <a href="/admin/platform" className="admin-header-platform">
              <span className="admin-header-platform-prefix">Konsol </span>platform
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

import { requireUser } from "@/server/auth/session";
import { logout } from "../actions";

export const dynamic = "force-dynamic";

export default async function AdminAppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await requireUser();

  return (
    <div className="admin-shell">
      <header className="admin-header">
        <span className="admin-brand">Servana Studio</span>
        <div className="admin-header-user">
          <span>{user.fullName}</span>
          <form action={logout}>
            <button type="submit" className="admin-button admin-button-quiet">
              Keluar
            </button>
          </form>
        </div>
      </header>
      <main className="admin-main">{children}</main>
    </div>
  );
}

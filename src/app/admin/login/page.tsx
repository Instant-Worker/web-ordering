import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/server/auth/session";
import { StudioSignedOut } from "@/components/admin/StudioTelemetry";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";

export default async function AdminLoginPage() {
  if (await getCurrentUser()) redirect("/admin");

  return (
    <main className="admin-auth">
      <StudioSignedOut />
      <section
        className="admin-card studio-auth-card"
        aria-labelledby="login-title"
      >
        <span className="admin-brand-mark studio-auth-mark" aria-hidden="true">
          S
        </span>
        <h1 id="login-title">Masuk ke Servana Studio</h1>
        <p className="admin-muted">
          Gunakan email dan password akun staf Anda.
        </p>
        <LoginForm />
        <p className="admin-muted">
          Belum punya akun? <Link href="/admin/signup">Daftar</Link>
        </p>
      </section>
    </main>
  );
}

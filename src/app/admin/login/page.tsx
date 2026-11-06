import { ServanaLogo } from "@/components/brand/ServanaLogo";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/server/auth/session";
import { StudioSignedOut } from "@/components/admin/StudioTelemetry";
import { safeNext } from "@/server/auth/next";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next ?? "");
  if (await getCurrentUser()) redirect(next);

  return (
    <main className="admin-auth">
      <StudioSignedOut />
      <section
        className="admin-card studio-auth-card"
        aria-labelledby="login-title"
      >
        <div className="studio-auth-mark">
          <ServanaLogo kind="lambang" height={48} />
        </div>
        <h1 id="login-title">Masuk ke Servana Studio</h1>
        <p className="admin-muted">
          Gunakan email dan password akun staf Anda.
        </p>
        <LoginForm next={next === "/admin" ? undefined : next} />
        <p className="admin-muted">
          Belum punya akun? <Link href="/admin/signup">Daftar</Link>
        </p>
      </section>
    </main>
  );
}

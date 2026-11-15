import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { getCurrentUser } from "@/server/auth/session";
import { StudioSignedOut } from "@/components/admin/StudioTelemetry";
import { safeNext } from "@/server/auth/next";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<{ next?: string; untuk?: string }> }) {
  const query = await searchParams;
  const next = safeNext(query.next ?? "");
  if (await getCurrentUser()) redirect(next);
  // One sign-in for Studio and Servana Admin. `safeNext` never carries the platform console, so Admin staff
  // open /admin/login?untuk=admin to see the Admin colours; the param changes looks only, never access.
  const admin = query.untuk === "admin";

  return (
    <AuthShell variant={admin ? "admin" : "studio"} labelledBy="login-title">
      <StudioSignedOut />
      <h1 id="login-title">Masuk</h1>
      <p className="admin-muted">Gunakan akun {admin ? "Servana Admin" : "Studio"} Anda.</p>
      <LoginForm next={next === "/admin" ? undefined : next} />
      <p className="admin-muted">
        <Link href="/admin/lupa">Lupa kata sandi?</Link>
      </p>
      {admin ? null : (
        <p className="admin-muted">
          Belum punya akun? <Link href="/admin/signup">Daftar</Link>
        </p>
      )}
    </AuthShell>
  );
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/server/auth/session";
import { SignupForm } from "./SignupForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Daftar · Servana Studio" };

export default async function SignupPage() {
  if (await getCurrentUser()) redirect("/admin");

  return (
    <main className="admin-auth">
      <section
        className="admin-card studio-auth-card"
        aria-labelledby="signup-title"
      >
        <span className="admin-brand-mark studio-auth-mark" aria-hidden="true">
          S
        </span>
        <h1 id="signup-title">Buka toko di Servana</h1>
        <p className="admin-muted">
          Isi empat kolom ini. Toko Anda langsung siap diisi menu.
        </p>
        <SignupForm />
        <p className="admin-muted">
          Sudah punya akun? <Link href="/admin/login">Masuk</Link>
        </p>
      </section>
    </main>
  );
}

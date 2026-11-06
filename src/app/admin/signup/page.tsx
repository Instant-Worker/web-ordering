import { ServanaLogo } from "@/components/brand/ServanaLogo";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/server/auth/session";
import { SignupForm } from "./SignupForm";
import "../onboarding.css";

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
        <div className="studio-auth-mark">
          <ServanaLogo kind="lambang" height={48} />
        </div>
        <p className="studio-auth-step">Langkah 1 dari 4</p>
        <h1 id="signup-title">Buka toko di Servana</h1>
        <p className="admin-muted">Empat kolom. Menu, QR, dan pembayaran diatur setelah ini.</p>
        <SignupForm />
        <p className="admin-muted">
          Sudah punya akun? <Link href="/admin/login">Masuk</Link>
        </p>
      </section>
    </main>
  );
}

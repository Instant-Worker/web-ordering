import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { getCurrentUser } from "@/server/auth/session";
import { ForgotForm } from "./ForgotForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Atur ulang kata sandi · Servana", robots: { index: false } };

export default async function ForgotPasswordPage() {
  if (await getCurrentUser()) redirect("/admin");
  return (
    <AuthShell labelledBy="forgot-title">
      <h1 id="forgot-title">Atur ulang kata sandi</h1>
      <p className="admin-muted">Masukkan email akun Anda. Kami kirim tautan untuk membuat kata sandi baru. Berlaku untuk staf Studio dan admin Servana.</p>
      <ForgotForm />
      <p className="admin-muted">
        <Link href="/admin/login">Kembali ke halaman masuk</Link>
      </p>
    </AuthShell>
  );
}

import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
import { PASSWORD_MIN_LENGTH } from "@/server/auth/password";
import { getDb } from "@/server/db/client";
import { readPasswordReset } from "@/server/platform/people";
import { resetPasswordAction } from "./actions";
import { ResetForm } from "./ResetForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ganti kata sandi · Servana", robots: { index: false } };

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await readPasswordReset(getDb(), token);

  return (
    <AuthShell labelledBy="reset-title">
      {link.state !== "open" ? (
        <>
          <div className="auth-icon" data-tone="warning" aria-hidden="true">⏱</div>
          <h1 id="reset-title">Tautan tidak berlaku lagi</h1>
          <p className="admin-muted">
            Tautan ini sudah dipakai atau lewat batas waktu. Minta tautan baru, lalu buka dari email terbaru.
          </p>
          <Link className="admin-button" href="/admin/lupa">
            Minta tautan baru
          </Link>
          <p className="admin-muted">
            <Link href="/admin/login">Kembali ke halaman masuk</Link>
          </p>
        </>
      ) : (
        <>
          <h1 id="reset-title">Buat kata sandi baru</h1>
          <p className="admin-muted">Halo, {link.fullName}. Setelah disimpan, Anda keluar dari semua perangkat lain.</p>
          <ResetForm action={resetPasswordAction.bind(null, token)} email={link.email} minLength={PASSWORD_MIN_LENGTH} />
        </>
      )}
    </AuthShell>
  );
}

import { ServanaLogo } from "@/components/brand/ServanaLogo";
import Link from "next/link";
import { getDb } from "@/server/db/client";
import { readPasswordReset } from "@/server/platform/people";
import { resetPasswordAction } from "./actions";
import { ResetForm } from "./ResetForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ganti password · Servana Studio", robots: { index: false } };

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = await readPasswordReset(getDb(), token);

  return (
    <main className="admin-auth">
      <section className="admin-card studio-auth-card" aria-labelledby="reset-title">
        <div className="studio-auth-mark">
          <ServanaLogo kind="lambang" height={48} />
        </div>
        {link.state !== "open" ? (
          <>
            <h1 id="reset-title">{link.state === "expired" ? "Link sudah kedaluwarsa" : "Link tidak berlaku"}</h1>
            <p className="admin-muted">
              {link.state === "used"
                ? "Link ini sudah dipakai atau diganti dengan link baru."
                : "Minta link ganti password baru ke manajer atau admin Servana."}
            </p>
            <Link className="admin-button" href="/admin/login">
              Masuk
            </Link>
          </>
        ) : (
          <>
            <p className="studio-eyebrow">Ganti password</p>
            <h1 id="reset-title">Halo, {link.fullName}</h1>
            <p className="admin-muted">Buat password baru. Setelah disimpan, Anda keluar dari semua perangkat lain.</p>
            <ResetForm action={resetPasswordAction.bind(null, token)} email={link.email} />
          </>
        )}
      </section>
    </main>
  );
}

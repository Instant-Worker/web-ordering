import { ServanaLogo } from "@/components/brand/ServanaLogo";
import Link from "next/link";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { readInvite } from "@/server/staff/staff";
import { logout } from "../../actions";
import { AcceptButton, NewAccountForm } from "@/components/admin/AcceptForms";
import { acceptSignedIn, acceptWithNewAccount } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Undangan staf · Servana Studio", robots: { index: false } };

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [invite, user] = await Promise.all([readInvite(getDb(), token), getCurrentUser()]);

  return (
    <main className="admin-auth">
      <section className="admin-card studio-auth-card" aria-labelledby="invite-title">
        <div className="studio-auth-mark">
          <ServanaLogo kind="lambang" height={48} />
        </div>
        {invite.state !== "open" ? (
          <>
            <h1 id="invite-title">{invite.state === "expired" ? "Link sudah kedaluwarsa" : "Link tidak berlaku"}</h1>
            <p className="admin-muted">
              {invite.state === "expired"
                ? "Minta pemilik toko membuat link undangan baru dari Servana Studio."
                : invite.state === "used"
                  ? "Undangan ini sudah dipakai atau dibatalkan. Jika Anda sudah bergabung, silakan masuk."
                  : "Periksa lagi link dari pemilik toko, atau minta link baru."}
            </p>
            <Link className="admin-button" href="/admin/login">
              Masuk
            </Link>
          </>
        ) : (
          <>
            <p className="studio-eyebrow">Undangan staf</p>
            <h1 id="invite-title">Gabung dengan {invite.merchantName}</h1>
            <p className="admin-muted">
              Anda diundang sebagai <strong>{invite.roleName}</strong> untuk {invite.email}.
            </p>
            {user ? (
              user.email === invite.email ? (
                <AcceptButton action={acceptSignedIn.bind(null, token)} />
              ) : (
                <>
                  <p className="admin-error" role="alert">
                    Anda masuk sebagai {user.email}. Undangan ini untuk {invite.email}.
                  </p>
                  <form action={logout}>
                    <button type="submit" className="admin-button admin-button-quiet">
                      Keluar dan ganti akun
                    </button>
                  </form>
                </>
              )
            ) : invite.hasAccount ? (
              <>
                <p className="admin-muted">Email ini sudah punya akun Servana. Masuk dulu, lalu terima undangannya.</p>
                <Link className="admin-button" href={`/admin/login?next=${encodeURIComponent(`/admin/invite/${token}`)}`}>
                  Masuk untuk menerima
                </Link>
              </>
            ) : (
              <NewAccountForm action={acceptWithNewAccount.bind(null, token)} email={invite.email} fullName={invite.fullName} />
            )}
          </>
        )}
      </section>
    </main>
  );
}

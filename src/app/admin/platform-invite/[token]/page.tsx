import { ServanaLogo } from "@/components/brand/ServanaLogo";
import Link from "next/link";
import { AcceptButton, NewAccountForm } from "@/components/admin/AcceptForms";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { readPlatformAdminInvite } from "@/server/platform/people";
import { logout } from "../../actions";
import { acceptSignedIn, acceptWithNewAccount } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Undangan admin platform · Servana Studio", robots: { index: false } };

export default async function PlatformInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [invite, user] = await Promise.all([readPlatformAdminInvite(getDb(), token), getCurrentUser()]);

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
                ? "Minta admin platform Servana membuat link baru."
                : invite.state === "used"
                  ? "Undangan ini sudah dipakai atau dibatalkan. Jika Anda sudah bergabung, silakan masuk."
                  : "Periksa lagi link yang Anda terima, atau minta link baru."}
            </p>
            <Link className="admin-button" href="/admin/login">
              Masuk
            </Link>
          </>
        ) : (
          <>
            <p className="studio-eyebrow">Undangan admin platform</p>
            <h1 id="invite-title">Bergabung sebagai admin platform Servana</h1>
            <p className="admin-muted">
              {invite.invitedBy} mengundang {invite.email}. Admin platform bisa membuka semua merchant dan tokonya.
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
                <Link className="admin-button" href={`/admin/login?next=${encodeURIComponent(`/admin/platform-invite/${token}`)}`}>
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

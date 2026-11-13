import Link from "next/link";
import { Search } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { InviteLinkForm } from "@/components/admin/InviteLink";
import { effectivePlatformRole } from "@/server/auth/platform-roles";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { USER_SEARCH_LIMIT, searchUsers } from "@/server/platform/people";
import { passwordResetAction, revokeSessionsAction, userDisabledAction } from "../actions";
import { MERCHANT_STATUS_LABEL, formatAgo } from "../format";

export const metadata = { title: "Akun staf · Konsol platform" };

const MEMBER_STATUS: Record<string, string> = { active: "aktif", invited: "diundang", disabled: "nonaktif" };

export default async function PlatformPeoplePage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const me = await requirePlatformPermission("platform.people.read");
  // Only an owner touches a platform admin's account (ADR-114); the server refuses anyone else.
  const canTouchAdmins = effectivePlatformRole(me.platformRole) === "owner";
  const q = ((await searchParams).q ?? "").slice(0, 120);
  const users = await searchUsers(getDb(), q);

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Akun staf</h1>
        <p>
          Cari akun di semua merchant untuk membantu staf yang lupa password, kehilangan ponsel, atau harus dihentikan aksesnya. Pastikan
          dulu Anda bicara dengan orang yang benar sebelum mengirim link ganti password.
        </p>
      </header>

      <form className="platform-filter" role="search" aria-label="Cari akun">
        <label className="platform-search">
          <Search size={16} aria-hidden="true" />
          <span className="admin-visually-hidden">Email atau nama</span>
          <input type="search" name="q" defaultValue={q} placeholder="Email atau nama, minimal 2 huruf" minLength={2} maxLength={120} autoFocus />
        </label>
        <button type="submit" className="admin-button admin-button-quiet">
          Cari
        </button>
      </form>

      {q.trim().length < 2 ? (
        <p className="studio-empty">Ketik email atau nama untuk mencari.</p>
      ) : users.length === 0 ? (
        <p className="studio-empty">Tidak ada akun yang cocok dengan “{q}”.</p>
      ) : (
        <>
          {users.length === USER_SEARCH_LIMIT && (
            <p className="studio-notice">Menampilkan {USER_SEARCH_LIMIT} hasil pertama. Perjelas pencarian untuk melihat yang lain.</p>
          )}
          <ul className="platform-users">
            {users.map((user) => (
              <li key={user.userId} className="studio-card" data-inactive={user.disabled}>
                <div className="platform-merchant-head">
                  <div>
                    <h2>
                      {user.fullName}
                      {user.userId === me.userId && " (Anda)"}
                    </h2>
                    <p className="admin-muted">
                      {user.email} · aktif {formatAgo(user.lastSeenAt)} · {user.activeSessions} sesi Studio terbuka
                    </p>
                  </div>
                  {user.isPlatformAdmin && (
                    <span className="studio-chip" data-tone="primary">
                      Admin platform
                    </span>
                  )}
                  {user.disabled && (
                    <span className="studio-chip" data-tone="danger">
                      Akun nonaktif
                    </span>
                  )}
                </div>
                {user.memberships.length === 0 ? (
                  <p className="admin-muted">Belum bergabung di merchant mana pun.</p>
                ) : (
                  <ul className="platform-memberships" aria-label={`Merchant ${user.fullName}`}>
                    {user.memberships.map((m) => (
                      <li key={m.merchantSlug}>
                        <Link href={`/admin/platform/merchants/${m.merchantSlug}`}>{m.merchantName}</Link>
                        <span className="admin-muted">
                          {m.roleName}, {MEMBER_STATUS[m.status] ?? m.status}
                          {m.merchantStatus !== "active" &&
                            ` · merchant ${MERCHANT_STATUS_LABEL[m.merchantStatus as keyof typeof MERCHANT_STATUS_LABEL]?.toLowerCase() ?? m.merchantStatus}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {user.userId !== me.userId && (!user.isPlatformAdmin || canTouchAdmins) && (
                  <div className="platform-actions">
                    {!user.disabled && (
                      <InviteLinkForm
                        action={passwordResetAction.bind(null, user.userId)}
                        submitLabel="Buat link ganti password"
                        merchantName="Servana"
                        kind="password_reset"
                        variant="quiet"
                        className="platform-reset"
                        aria-label={`Link ganti password untuk ${user.fullName}`}
                      >
                        {null}
                      </InviteLinkForm>
                    )}
                    <ActionForm
                      action={revokeSessionsAction.bind(null, user.userId)}
                      confirm={`Keluarkan ${user.fullName} dari semua browser Studio dan perangkat Counter?`}
                      className="platform-inline-form"
                    >
                      <SubmitButton variant="quiet">Keluarkan dari semua perangkat</SubmitButton>
                    </ActionForm>
                    {!user.isPlatformAdmin && (
                      <ActionForm
                        action={userDisabledAction.bind(null, user.userId, !user.disabled)}
                        confirm={
                          user.disabled
                            ? undefined
                            : `Nonaktifkan akun ${user.fullName}? Ia langsung keluar dan tidak bisa masuk ke merchant mana pun sampai diaktifkan lagi.`
                        }
                        announceSaved={false}
                        className="platform-inline-form"
                      >
                        <SubmitButton variant={user.disabled ? "primary" : "danger"}>{user.disabled ? "Aktifkan akun" : "Nonaktifkan akun"}</SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

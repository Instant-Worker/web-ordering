import { ShieldCheck } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { InviteLinkForm } from "@/components/admin/InviteLink";
import { PLATFORM_ROLES, PLATFORM_ROLE_LABEL } from "@/server/auth/platform-roles";
import { requirePlatformPermission } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listPlatformAdmins } from "@/server/platform/people";
import { invitePlatformAdminAction, revokePlatformAdminAction, revokePlatformInviteAction, setPlatformRoleAction } from "../actions";
import { formatAgo, formatDateTime } from "../format";

export const metadata = { title: "Admin platform · Konsol platform" };

export default async function PlatformAdminsPage() {
  const me = await requirePlatformPermission("platform.roles.manage");
  const { admins, invites } = await listPlatformAdmins(getDb());

  return (
    <>
      <header className="studio-page-head">
        <p className="studio-eyebrow">Konsol platform</p>
        <h1>Admin platform</h1>
        <p>
          Setiap orang punya satu peran. Owner mengurus semuanya, admin mengurus merchant dan akun staf, keuangan mengurus tarif dan tagihan, dukungan membantu merchant tanpa melihat uang. Berikan hanya kepada tim Servana.
        </p>
      </header>

      <section className="studio-section" aria-labelledby="admins-title">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <ShieldCheck size={20} />
          </span>
          <div>
            <h2 id="admins-title">{admins.length} admin</h2>
            <p>Anda tidak bisa mencabut akses Anda sendiri, dan harus selalu ada minimal satu admin aktif.</p>
          </div>
        </header>
        <ul className="platform-people">
          {admins.map((admin) => (
            <li key={admin.userId}>
              <span>
                <strong>
                  {admin.fullName}
                  {admin.userId === me.userId && " (Anda)"}
                </strong>
                <span className="admin-muted">
                  {admin.email} · aktif {formatAgo(admin.lastSeenAt)}
                </span>
              </span>
              <span className="studio-chip">{PLATFORM_ROLE_LABEL[admin.role]}</span>
              {admin.disabled && <span className="studio-chip" data-tone="warning">Akun nonaktif</span>}
              {admin.userId !== me.userId && (
                <ActionForm action={setPlatformRoleAction.bind(null, admin.userId)} className="platform-inline-form">
                  <label>
                    <span className="admin-visually-hidden">Peran {admin.fullName}</span>
                    <select name="role" defaultValue={admin.role}>
                      {PLATFORM_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {PLATFORM_ROLE_LABEL[role]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <SubmitButton variant="quiet">Ubah peran</SubmitButton>
                </ActionForm>
              )}
              {admin.userId !== me.userId && (
                <ActionForm
                  action={revokePlatformAdminAction.bind(null, admin.userId)}
                  confirm={`Cabut akses admin platform ${admin.fullName}? Akunnya tetap ada, tapi tidak bisa membuka merchant lain.`}
                  announceSaved={false}
                  className="platform-inline-form"
                >
                  <SubmitButton variant="danger">Cabut akses</SubmitButton>
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="studio-section" aria-labelledby="invite-admin-title">
        <header>
          <div>
            <h2 id="invite-admin-title">Undang admin platform</h2>
            <p>Link berlaku 3 hari dan hanya tampil sekali. Jika email itu sudah punya akun, penerima masuk dulu lalu menerima undangan.</p>
          </div>
        </header>
        {invites.length > 0 && (
          <ul className="platform-people">
            {invites.map((invite) => (
              <li key={invite.id}>
                <span>
                  <strong>{invite.email}</strong>
                  <span className="admin-muted">
                    {PLATFORM_ROLE_LABEL[invite.role]} · diundang {invite.invitedBy} · {invite.expired ? "kedaluwarsa" : "berlaku sampai"} {formatDateTime(invite.expiresAt)}
                  </span>
                </span>
                <ActionForm action={revokePlatformInviteAction.bind(null, invite.id)} announceSaved={false} className="platform-inline-form">
                  <SubmitButton variant="quiet">Batalkan</SubmitButton>
                </ActionForm>
              </li>
            ))}
          </ul>
        )}
        <InviteLinkForm action={invitePlatformAdminAction} submitLabel="Buat link undangan" merchantName="Servana" kind="platform_admin" resetOnSave>
          <div className="studio-form-grid">
            <label>
              Email
              <input name="email" type="email" required maxLength={320} autoComplete="off" />
            </label>
            <label>
              Peran
              <select name="role" defaultValue="admin">
                {PLATFORM_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {PLATFORM_ROLE_LABEL[role]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Nama (opsional)
              <input name="fullName" maxLength={120} autoComplete="off" />
            </label>
          </div>
        </InviteLinkForm>
      </section>
    </>
  );
}

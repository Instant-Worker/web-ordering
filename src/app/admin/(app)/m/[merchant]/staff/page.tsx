import { distinctStoreNames } from "@/lib/stores/names";
import Link from "next/link";
import { KeyRound, MailPlus, ShieldCheck, Users } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { InviteLinkForm } from "@/components/admin/InviteLink";
import { StaffResetLink } from "@/components/admin/StaffResetLink";
import { StoreAccessField } from "@/components/admin/StoreAccessField";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listInvites, listRoles, listStaff, type StaffMember, type StaffRole } from "@/server/staff/staff";
import { accessibleStoreIds } from "@/server/stores/access";
import { listStores } from "@/server/stores/config";
import { configuredSender } from "@/server/crm/providers";
import { inviteEmailAvailable, inviteEmailChip as chipFor, inviteIntro, staffPageIntro } from "@/server/staff/invite-email";
import { clearPinAction, inviteAction, memberActiveAction, renewInviteAction, resetLinkAction, revokeInviteAction, updateMemberAction } from "./actions";

export const metadata = { title: "Staf · Servana Studio" };

function ago(date: Date, now: Date): string {
  const minutes = Math.round((now.getTime() - date.getTime()) / 60000);
  if (minutes < 5) return "aktif sekarang";
  if (minutes < 60) return `aktif ${minutes} menit lalu`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `aktif ${hours} jam lalu`;
  return `aktif ${Math.round(hours / 24)} hari lalu`;
}

function day(date: Date): string {
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(date);
}

function initials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

function storeNames(ids: string[] | null, names: Map<string, string>): string {
  if (!ids) return "Semua cabang";
  return ids.map((id) => names.get(id) ?? "Cabang dihapus").join(", ");
}

function RoleSelect({ roles, value, name = "roleId" }: { roles: StaffRole[]; value?: string; name?: string }) {
  return (
    <select name={name} defaultValue={value ?? roles.find((r) => r.name === "Kasir")?.id ?? roles[0]?.id} required>
      {roles.map((role) => (
        <option key={role.id} value={role.id}>
          {role.name}
          {role.description ? ` · ${role.description}` : ""}
        </option>
      ))}
    </select>
  );
}

export default async function StaffPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "staff.manage")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur staf {access.merchantName}.</p>;
  }
  const db = getDb();
  const emailOn = inviteEmailAvailable(configuredSender());
  const now = new Date();
  const reach = await accessibleStoreIds(db, access.merchantId, access.membershipId);
  // A manager of some stores sees the people and invites of those stores, not the whole merchant's.
  const [members, invites, roles, allStores, ownStores] = await Promise.all([
    listStaff(db, access.merchantId, reach),
    listInvites(db, access.merchantId, now, reach),
    listRoles(db, access.merchantId),
    listStores(db, access.merchantId, null),
    listStores(db, access.merchantId, access.membershipId),
  ]);
  const names = distinctStoreNames(allStores);
  const stores = ownStores.map((s) => ({ id: s.id, name: s.name, code: s.code }));
  // Roles this manager may hand out: none stronger than their own.
  const grantable = roles.filter((role) => role.permissions.every((code) => hasPermission(access, code)));
  const manageable = (member: StaffMember) =>
    member.membershipId !== access.membershipId &&
    grantable.some((role) => role.id === member.roleId) &&
    (!reach || (member.storeIds !== null && member.storeIds.every((id) => reach.has(id))));
  const active = members.filter((m) => m.status !== "disabled");
  const disabled = members.filter((m) => m.status === "disabled");
  const base = `/admin/m/${slug}/staff`;

  return (
    <>
      <header className="studio-page-head">
        <div>
          <p className="studio-eyebrow">Tim {access.merchantName}</p>
          <h1>Staf</h1>
          <p>{staffPageIntro(emailOn)}</p>
        </div>
      </header>
      <div className="studio-toolbar">
        <Link href={`${base}/roles`} className="admin-button admin-button-quiet">
          <ShieldCheck size={16} aria-hidden="true" /> Peran & izin
        </Link>
        <Link href={`/admin/m/${slug}/pin`} className="admin-button admin-button-quiet">
          <KeyRound size={16} aria-hidden="true" /> PIN persetujuan Anda
        </Link>
      </div>

      <section id="undang" className="studio-section" aria-labelledby="judul-undang">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <MailPlus size={20} />
          </span>
          <div>
            <h2 id="judul-undang">Undang staf</h2>
            <p>{inviteIntro(emailOn)}</p>
          </div>
        </header>
        <InviteLinkForm
          action={inviteAction.bind(null, slug)}
          merchantName={access.merchantName}
          submitLabel="Buat link undangan"
          resetOnSave
          aria-label="Undang staf"
        >
          <div className="studio-form-grid">
            <label>
              Email
              <input name="email" type="email" required maxLength={320} autoComplete="off" placeholder="nama@contoh.com" />
            </label>
            <label>
              Nama (opsional)
              <input name="fullName" maxLength={120} placeholder="Rina" />
            </label>
            <label>
              Peran
              <RoleSelect roles={grantable} />
            </label>
          </div>
          <StoreAccessField stores={stores} value={null} allowAll={!reach} explicit />
        </InviteLinkForm>
      </section>

      {invites.length > 0 && (
        <section id="undangan" className="studio-section" aria-labelledby="judul-undangan">
          <header>
            <span className="studio-icon-tile" aria-hidden="true">
              <KeyRound size={20} />
            </span>
            <div>
              <h2 id="judul-undangan">Menunggu diterima</h2>
              <p>Buat link baru jika link lama hilang atau kedaluwarsa. Link lama langsung berhenti.</p>
            </div>
          </header>
          <ul className="studio-staff-list">
            {invites.map((invite) => {
              const chip = invite.expired ? null : chipFor(invite.emailStatus);
              return (
              <li key={invite.id} className="studio-staff" data-status={invite.expired ? "expired" : "invited"}>
                <div className="studio-staff-head">
                  <span className="studio-avatar" aria-hidden="true">
                    {initials(invite.fullName ?? invite.email)}
                  </span>
                  <div>
                    <strong>{invite.fullName ?? invite.email}</strong>
                    <span className="studio-device-meta">
                      {invite.fullName ? `${invite.email} · ` : ""}
                      {invite.roleName} · {storeNames(invite.storeIds, names)}
                    </span>
                  </div>
                  <span className="studio-chip" data-tone={invite.expired ? "danger" : "warning"}>
                    {invite.expired ? "Kedaluwarsa" : `Sampai ${day(invite.expiresAt)}`}
                  </span>
                  {chip && (
                    <span className="studio-chip" data-tone={chip.tone === "neutral" ? undefined : chip.tone}>
                      {chip.label}
                    </span>
                  )}
                </div>
                <div className="studio-staff-actions">
                  <InviteLinkForm
                    action={renewInviteAction.bind(null, slug)}
                    merchantName={access.merchantName}
                    submitLabel="Buat link baru"
                    variant="quiet"
                    aria-label={`Link baru untuk ${invite.email}`}
                  >
                    <input type="hidden" name="inviteId" value={invite.id} />
                    <input type="hidden" name="email" value={invite.email} />
                  </InviteLinkForm>
                  <ActionForm
                    action={revokeInviteAction.bind(null, slug)}
                    announceSaved={false}
                    confirm={`Batalkan undangan untuk ${invite.email}? Linknya langsung berhenti.`}
                    aria-label={`Batalkan undangan ${invite.email}`}
                  >
                    <input type="hidden" name="inviteId" value={invite.id} />
                    <SubmitButton variant="danger">Batalkan</SubmitButton>
                  </ActionForm>
                </div>
              </li>
              );
            })}
          </ul>
        </section>
      )}

      <section id="staf" className="studio-section" aria-labelledby="judul-staf">
        <header>
          <span className="studio-icon-tile" aria-hidden="true">
            <Users size={20} />
          </span>
          <div>
            <h2 id="judul-staf">Staf aktif</h2>
            <p>Perubahan peran atau cabang langsung berlaku. Staf yang sedang di kasir diminta masuk lagi.</p>
          </div>
        </header>
        <ul className="studio-staff-list">
          {active.map((member) => {
            const own = member.membershipId === access.membershipId;
            const canEdit = manageable(member);
            return (
              <li key={member.membershipId} className="studio-staff" data-status={member.status}>
                <details className="studio-staff-card">
                  <summary>
                    <span className="studio-avatar" aria-hidden="true">
                      {initials(member.fullName)}
                    </span>
                    <span className="studio-staff-title">
                      <strong>
                        {member.fullName}
                        {own ? " (Anda)" : ""}
                      </strong>
                      <span className="studio-device-meta">
                        {member.email} · {storeNames(member.storeIds, names)}
                        {member.lastActiveAt ? ` · ${ago(member.lastActiveAt, now)}` : ""}
                        {member.pinSet ? " · PIN diatur" : ""}
                      </span>
                    </span>
                    <span className="studio-chip" data-tone={member.roleName === "Owner" ? "primary" : undefined}>
                      {member.roleName}
                    </span>
                  </summary>
                  <div className="studio-staff-body">
                    {canEdit ? (
                      <>
                        <ActionForm
                          action={updateMemberAction.bind(null, slug)}
                          className="admin-form studio-invite-form"
                          aria-label={`Akses ${member.fullName}`}
                        >
                          <input type="hidden" name="membershipId" value={member.membershipId} />
                          <label className="studio-field">
                            Peran
                            <RoleSelect roles={grantable} value={member.roleId} />
                          </label>
                          <StoreAccessField stores={stores} value={member.storeIds} allowAll={!reach} />
                          <label className="studio-field">
                            Nomor HP (opsional)
                            <input name="phone" type="tel" inputMode="tel" autoComplete="off" defaultValue={member.phone ?? ""} placeholder="0812 3456 7890" />
                            <small>Dipakai untuk mengenali nomor staf di kasir. Kosongkan kalau tidak perlu.</small>
                          </label>
                          <div className="studio-form-actions">
                            <SubmitButton>Simpan akses</SubmitButton>
                          </div>
                        </ActionForm>
                        {member.status === "active" && <StaffResetLink action={resetLinkAction.bind(null, slug)} membershipId={member.membershipId} name={member.fullName} />}
                        {member.pinSet && (
                          <ActionForm
                            action={clearPinAction.bind(null, slug)}
                            announceSaved={false}
                            confirm={`Hapus PIN persetujuan ${member.fullName}? Mereka perlu mengatur PIN baru di Studio sebelum bisa menyetujui di kasir lagi.`}
                            aria-label={`Hapus PIN ${member.fullName}`}
                          >
                            <input type="hidden" name="membershipId" value={member.membershipId} />
                            <SubmitButton variant="quiet">Hapus PIN</SubmitButton>
                          </ActionForm>
                        )}
                        <ActionForm
                          action={memberActiveAction.bind(null, slug)}
                          announceSaved={false}
                          confirm={`${member.fullName} langsung keluar dari Studio dan kasir ${access.merchantName}. Nonaktifkan?`}
                          aria-label={`Nonaktifkan ${member.fullName}`}
                        >
                          <input type="hidden" name="membershipId" value={member.membershipId} />
                          <input type="hidden" name="active" value="false" />
                          <SubmitButton variant="danger">Nonaktifkan</SubmitButton>
                        </ActionForm>
                      </>
                    ) : (
                      <p className="studio-muted">
                        {own
                          ? "Ini akun Anda. Akses Anda diubah oleh pemilik lain."
                          : "Staf ini punya izin atau cabang di luar akses Anda, jadi hanya pemilik yang bisa mengubahnya."}
                      </p>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      </section>

      {disabled.length > 0 && (
        <section id="nonaktif" className="studio-section studio-section-plain" aria-labelledby="judul-nonaktif">
          <h2 id="judul-nonaktif" className="studio-subhead">
            Nonaktif
          </h2>
          <ul className="studio-staff-list">
            {disabled.map((member) => (
              <li key={member.membershipId} className="studio-staff" data-status="disabled">
                <div className="studio-staff-head">
                  <span className="studio-avatar" aria-hidden="true">
                    {initials(member.fullName)}
                  </span>
                  <div>
                    <strong>{member.fullName}</strong>
                    <span className="studio-device-meta">
                      {member.email} · {member.roleName}
                    </span>
                  </div>
                  {manageable(member) && (
                    <ActionForm
                      action={memberActiveAction.bind(null, slug)}
                      announceSaved={false}
                      aria-label={`Aktifkan ${member.fullName}`}
                    >
                      <input type="hidden" name="membershipId" value={member.membershipId} />
                      <input type="hidden" name="active" value="true" />
                      <SubmitButton variant="quiet">Aktifkan lagi</SubmitButton>
                    </ActionForm>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

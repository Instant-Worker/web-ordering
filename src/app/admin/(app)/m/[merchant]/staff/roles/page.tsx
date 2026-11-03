import Link from "next/link";
import { Plus, ShieldCheck } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { ROLE_LIMITED_MESSAGE, isLimitedToSomeStores, listPermissionGroups, listRoles, type PermissionGroup, type StaffRole } from "@/server/staff/staff";
import { accessibleStoreIds } from "@/server/stores/access";
import { createRoleAction, deleteRoleAction, updateRoleAction } from "../actions";

export const metadata = { title: "Peran & izin · Servana Studio" };

const MODULE_NAMES: Record<string, string> = {
  menu: "Menu",
  order: "Pesanan",
  payment: "Pembayaran",
  counter: "Kasir",
  store: "Cabang",
  stock: "Stok",
  report: "Laporan",
  charge: "Pajak & biaya",
  promotion: "Promo",
  brand: "Brand",
  staff: "Staf",
  crm: "Pelanggan (CRM)",
  integration: "Integrasi",
};

function PermissionPicker({
  groups,
  chosen,
  holds,
  disabled,
}: {
  groups: PermissionGroup[];
  chosen: Set<string>;
  holds: (code: string) => boolean;
  disabled: boolean;
}) {
  return (
    <div className="studio-permission-grid">
      {groups.map((group) => (
        <fieldset key={group.module} className="studio-permission-group" disabled={disabled}>
          <legend>{MODULE_NAMES[group.module] ?? group.module}</legend>
          {group.permissions.map((permission) => (
            <label key={permission.code} className="studio-permission" data-locked={!holds(permission.code) || undefined}>
              <input
                type="checkbox"
                name="permissions"
                value={permission.code}
                defaultChecked={chosen.has(permission.code)}
                disabled={!holds(permission.code)}
              />
              <span>{permission.description}</span>
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}

function RoleFields({
  role,
  groups,
  holds,
  disabled,
}: {
  role: StaffRole | null;
  groups: PermissionGroup[];
  holds: (code: string) => boolean;
  disabled: boolean;
}) {
  return (
    <>
      <div className="studio-form-grid">
        <label>
          Nama peran
          <input name="name" defaultValue={role?.name ?? ""} maxLength={40} required placeholder="Barista" disabled={disabled} />
        </label>
        <label>
          Keterangan (opsional)
          <input
            name="description"
            defaultValue={role?.description ?? ""}
            maxLength={200}
            placeholder="Membuat minuman di bar"
            disabled={disabled}
          />
        </label>
      </div>
      <PermissionPicker groups={groups} chosen={new Set(role?.permissions ?? [])} holds={holds} disabled={disabled} />
    </>
  );
}

export default async function RolesPage({ params }: { params: Promise<{ merchant: string }> }) {
  const { merchant: slug } = await params;
  const { access } = await requireMerchant(slug);
  if (!hasPermission(access, "staff.manage")) {
    return <p className="admin-error">Akun Anda tidak punya izin mengatur peran {access.merchantName}.</p>;
  }
  const db = getDb();
  const [roles, groups, reach] = await Promise.all([
    listRoles(db, access.merchantId),
    listPermissionGroups(db),
    accessibleStoreIds(db, access.merchantId, access.membershipId),
  ]);
  const storeLimited = await isLimitedToSomeStores(db, access.merchantId, reach);
  const holds = (code: string) => hasPermission(access, code);
  const ownRole = access.roleName;

  return (
    <>
      <nav aria-label="Lokasi" className="admin-breadcrumb">
        <Link href={`/admin/m/${slug}/staff`}>Staf</Link> / <span>Peran & izin</span>
      </nav>
      <header className="studio-page-head">
        <div>
          <p className="studio-eyebrow">Staf</p>
          <h1>Peran & izin</h1>
          <p>Peran menentukan apa yang boleh dilakukan staf di Studio dan Servana Counter. Anda hanya bisa memberi izin yang Anda punya.</p>
        </div>
      </header>

      {storeLimited ? (
        <p className="studio-notice">{ROLE_LIMITED_MESSAGE}</p>
      ) : (
        <details className="studio-add-sheet">
          <summary className="admin-button">
            <Plus size={16} aria-hidden="true" /> Peran baru
          </summary>
          <div className="admin-panel">
            <ActionForm
              action={createRoleAction.bind(null, slug)}
              className="admin-form studio-role-form"
              resetOnSave
              aria-label="Peran baru"
            >
              <RoleFields role={null} groups={groups} holds={holds} disabled={false} />
              <div className="studio-form-actions">
                <SubmitButton>Tambah peran</SubmitButton>
              </div>
            </ActionForm>
          </div>
        </details>
      )}

      <ul className="studio-role-list">
        {roles.map((role) => {
          const locked = role.isSystem || storeLimited || role.name === ownRole || !role.permissions.every(holds);
          const reason = role.isSystem
            ? "Owner selalu punya semua izin."
            : storeLimited
              ? ROLE_LIMITED_MESSAGE
              : role.name === ownRole
                ? "Ini peran Anda sendiri, jadi diubah oleh pemilik lain."
                : !role.permissions.every(holds)
                  ? "Peran ini punya izin yang tidak Anda punya."
                  : null;
          const people = role.members + role.invites;
          let reason = role.isSystem
            ? "Owner selalu punya semua izin."
            : storeLimited
              ? ROLE_LIMITED_MESSAGE
              : role.name === ownRole
                ? "Ini peran Anda sendiri, jadi diubah oleh pemilik lain."
                : !role.permissions.every(holds)
                  ? "Peran ini punya izin yang tidak Anda punya."
                  : null;
          if (!reason && people > 0) {
            if (role.members > 0 && role.invites > 0) {
              reason = `Masih dipegang ${role.members} staf dan dipakai ${role.invites} undangan.`;
            } else if (role.members > 0) {
              reason = `Masih dipegang ${role.members} staf.`;
            } else {
              reason = `Dipakai ${role.invites} undangan yang belum diterima.`;
            }
          }
          return (
            <li key={role.id}>
              <details className="studio-printer studio-role">
                <summary>
                  <span className="studio-icon-tile" aria-hidden="true">
                    <ShieldCheck size={18} />
                  </span>
                  <span className="studio-printer-title">
                    <strong>{role.name}</strong>
                    <span className="studio-device-meta">
                      {role.description ? `${role.description} · ` : ""}
                      {role.permissions.length} izin
                    </span>
                  </span>
                  <span className="studio-chip">{role.members} staf</span>
                </summary>
                <div className="studio-printer-body">
                  {reason && <p className="studio-notice">{reason}</p>}
                  <ActionForm
                    action={updateRoleAction.bind(null, slug)}
                    className="admin-form studio-role-form"
                    aria-label={`Peran ${role.name}`}
                  >
                    <input type="hidden" name="roleId" value={role.id} />
                    <RoleFields role={role} groups={groups} holds={holds} disabled={locked} />
                    {!locked && (
                      <div className="studio-form-actions">
                        <SubmitButton>Simpan peran</SubmitButton>
                      </div>
                    )}
                  </ActionForm>
                  {!locked && people === 0 && (
                    <ActionForm
                      action={deleteRoleAction.bind(null, slug)}
                      announceSaved={false}
                      confirm={`Hapus peran ${role.name}?`}
                      aria-label={`Hapus peran ${role.name}`}
                    >
                      <input type="hidden" name="roleId" value={role.id} />
                      <SubmitButton variant="danger">Hapus peran</SubmitButton>
                    </ActionForm>
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </>
  );
}

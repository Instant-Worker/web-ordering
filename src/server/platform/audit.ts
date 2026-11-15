import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";

type Db = Kysely<DB> | Transaction<DB>;

/** Every platform action written to `platform_audit_log`, with its label in the activity list. */
const PLATFORM_ACTIONS = {
  merchant_created: "Menambah merchant",
  merchant_updated: "Mengubah merchant",
  merchant_status_changed: "Mengubah status merchant",
  merchant_opened: "Membuka merchant pertama kali",
  store_created: "Menambah toko",
  store_active_changed: "Mengubah status toko",
  store_plan_changed: "Mengubah paket toko",
  agent_admin_switched: "Menyalakan atau mematikan asisten (agent) merchant",
  owner_invited: "Mengundang pemilik",
  platform_admin_invited: "Mengundang admin platform",
  platform_admin_invite_revoked: "Membatalkan undangan admin platform",
  platform_admin_granted: "Menjadi admin platform",
  platform_admin_revoked: "Mencabut admin platform",
  platform_role_changed: "Mengubah peran admin platform",
  user_disabled: "Menonaktifkan akun",
  user_enabled: "Mengaktifkan akun",
  user_sessions_revoked: "Mengeluarkan akun dari semua perangkat",
  password_reset_link_created: "Membuat link ganti password",
  password_reset_requested: "Meminta link ganti password",
  password_reset_used: "Mengganti password lewat link",
  whatsapp_template_set: "Mengatur template WhatsApp",
  wa_ai_quota_reset: "Mereset kuota balasan AI order WhatsApp",
  commission_proposed: "Mengusulkan tarif komisi",
  commission_approved: "Menyetujui tarif komisi",
  commission_rejected: "Menolak usulan tarif komisi",
  commission_cancelled: "Menarik usulan tarif komisi",
  invoice_drafted: "Membuat draf tagihan layanan",
  invoice_issued: "Menerbitkan tagihan layanan",
  invoice_paid: "Menandai tagihan layanan dibayar",
  invoice_voided: "Membatalkan tagihan layanan",
  platform_setting_changed: "Mengubah pengaturan platform",
  web_ai_quota_adjusted: "Menaikkan atau mereset kuota balasan AI chat web",
} as const;

export type PlatformAction = keyof typeof PLATFORM_ACTIONS;

/** The money-related actions, for the finance filter of the activity list (ADM-08). */
export const FINANCE_ACTIONS = Object.keys(PLATFORM_ACTIONS).filter((action) => /^(commission_|invoice_|platform_setting_)/.test(action)) as PlatformAction[];

export interface PlatformAuditEntry {
  action: PlatformAction;
  merchantId?: string | null;
  storeId?: string | null;
  targetUserId?: string | null;
  detail?: Record<string, unknown>;
}

/** Records one platform action. `actorUserId` is null only for scripts. */
export async function platformAudit(db: Db, actorUserId: string | null, entry: PlatformAuditEntry, now = new Date()): Promise<void> {
  await db
    .insertInto("platform_audit_log")
    .values({
      actor_user_id: actorUserId,
      action: entry.action,
      merchant_id: entry.merchantId ?? null,
      store_id: entry.storeId ?? null,
      target_user_id: entry.targetUserId ?? null,
      detail: entry.detail === undefined ? null : JSON.stringify(entry.detail),
      created_at: now,
    })
    .execute();
}

export interface PlatformActivity {
  id: string;
  action: PlatformAction;
  label: string;
  actorName: string | null;
  actorEmail: string | null;
  merchantName: string | null;
  merchantSlug: string | null;
  storeName: string | null;
  targetName: string | null;
  targetEmail: string | null;
  detail: Record<string, unknown> | null;
  createdAt: Date;
}

export const ACTIVITY_PAGE_SIZE = 50;

/** The newest platform actions, optionally for one merchant, `before` an id for the next page. */
export async function listPlatformActivity(
  db: Db,
  filter: { merchantId?: string; before?: string; limit?: number; actions?: readonly PlatformAction[] } = {},
): Promise<PlatformActivity[]> {
  let query = db
    .selectFrom("platform_audit_log as a")
    .leftJoin("users as actor", "actor.id", "a.actor_user_id")
    .leftJoin("users as target", "target.id", "a.target_user_id")
    .leftJoin("merchants as m", "m.id", "a.merchant_id")
    .leftJoin("stores as s", "s.id", "a.store_id")
    .select([
      "a.id",
      "a.action",
      "a.detail",
      "a.created_at",
      "actor.full_name as actor_name",
      "actor.email as actor_email",
      "target.full_name as target_name",
      "target.email as target_email",
      "m.name as merchant_name",
      "m.slug as merchant_slug",
      "s.name as store_name",
    ])
    .orderBy("a.id", "desc")
    .limit(filter.limit ?? ACTIVITY_PAGE_SIZE);
  if (filter.merchantId) query = query.where("a.merchant_id", "=", filter.merchantId);
  if (filter.actions) query = query.where("a.action", "in", [...filter.actions]);
  if (filter.before && /^\d{1,18}$/.test(filter.before)) query = query.where("a.id", "<", filter.before);
  const rows = await query.execute();
  return rows.map((row) => {
    const action = row.action as PlatformAction;
    return {
      id: String(row.id),
      action,
      label: PLATFORM_ACTIONS[action] ?? row.action,
      actorName: row.actor_name,
      actorEmail: row.actor_email,
      merchantName: row.merchant_name,
      merchantSlug: row.merchant_slug,
      storeName: row.store_name,
      targetName: row.target_name,
      targetEmail: row.target_email,
      detail: (row.detail as Record<string, unknown> | null) ?? null,
      createdAt: new Date(row.created_at),
    };
  });
}

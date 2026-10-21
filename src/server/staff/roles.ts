import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";

/**
 * Starting roles every merchant gets next to Owner. They are ordinary roles the owner can rename,
 * change or delete; migration 0014 added the same set to merchants that existed before.
 */
export const STARTER_ROLES: readonly { name: string; description: string; permissions: readonly string[] }[] = [
  {
    name: "Manajer toko",
    description: "Mengatur toko, meja, perangkat, shift dan laporan",
    permissions: [
      "menu.read",
      "menu.availability",
      "store.read",
      "store.write",
      "table.manage",
      "counter.access",
      "device.manage",
      "shift.manage",
      "order.create",
      "order.cancel",
      "order.void",
      "order.discount",
      "order.open_price",
      "order.kitchen",
      "payment.take",
      "report.read",
      "report.close_day",
      "expense.manage",
      "stock.manage",
      // Pelanggan, read only (PM CRM on #550): new merchants only, existing roles are never rewritten.
      // A manager limited to some stores sees only their customers (crmStoreScope), contact masked.
      "crm.read",
    ],
  },
  {
    name: "Kasir",
    description: "Menerima pesanan dan pembayaran di Servana Counter",
    permissions: [
      "menu.read",
      "menu.availability",
      "counter.access",
      "order.create",
      "order.cancel",
      "payment.take",
      "table.manage",
      "shift.manage",
    ],
  },
  {
    name: "Dapur",
    description: "Melihat pesanan dan mengubah status masak",
    permissions: ["menu.read", "menu.availability", "counter.access", "order.kitchen"],
  },
];

export async function addStarterRoles(db: Kysely<DB> | Transaction<DB>, merchantId: string): Promise<void> {
  for (const template of STARTER_ROLES) {
    const role = await db
      .insertInto("roles")
      .values({ merchant_id: merchantId, name: template.name, description: template.description, is_system: false })
      .onConflict((oc) => oc.columns(["merchant_id", "name"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!role) continue;
    await db
      .insertInto("role_permissions")
      .values(template.permissions.map((code) => ({ role_id: role.id, permission_code: code })))
      .execute();
  }
}

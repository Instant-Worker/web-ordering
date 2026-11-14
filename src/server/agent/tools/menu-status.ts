import "server-only";
import { sql, type Kysely } from "kysely";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import type { DB } from "@/server/db/types";
import { reportTable, reportTableSchema, type ReportTable } from "../report-table";
import { defineAgentTool } from "../tool";

const count = (n: unknown) => Number(n ?? 0);

/**
 * How far the menu is set up, as counts: categories, dishes on sale, dishes switched off, and what is missing on the dishes on
 * sale (a photo, a price). It reads the merchant's menu and writes nothing; the document-to-draft flow stays Studio's own
 * "Impor menu", which shows the owner a draft and saves nothing until they confirm.
 */
export async function buildMenuStatusTable(db: Kysely<DB>, merchantId: string, slug: string, now = new Date()): Promise<ReportTable> {
  const today = now.toISOString().slice(0, 10);
  const [categories, dishes] = await Promise.all([
    db.selectFrom("categories").select((eb) => eb.fn.countAll<string>().as("n")).where("merchant_id", "=", merchantId).executeTakeFirst(),
    db
      .selectFrom("dishes as d")
      .select((eb) => [
        eb.fn.countAll<string>().filterWhere("d.is_active", "=", true).as("active"),
        eb.fn.countAll<string>().filterWhere("d.is_active", "=", false).as("inactive"),
        eb.fn
          .countAll<string>()
          .filterWhere("d.is_active", "=", true)
          .filterWhere((w) => w.not(w.exists(w.selectFrom("dish_images as i").select("i.id").whereRef("i.dish_id", "=", "d.id"))))
          .as("noPhoto"),
        eb.fn
          .countAll<string>()
          .filterWhere("d.is_active", "=", true)
          .filterWhere((w) => w.not(w.exists(w.selectFrom("category_dishes as cd").select("cd.dish_id").whereRef("cd.dish_id", "=", "d.id"))))
          .as("noCategory"),
        eb.fn.countAll<string>().filterWhere("d.is_active", "=", true).filterWhere(sql<boolean>`d.base_price = 0`).filterWhere("d.is_open_price", "=", false).as("noPrice"),
      ])
      .where("d.merchant_id", "=", merchantId)
      // Customization choices are rows of `dishes` too (kind "modifier"); the Menu page and every menu query leave them out.
      .where("d.kind", "=", "item")
      .where("d.deleted_at", "is", null)
      .executeTakeFirst(),
  ]);
  const rows = [
    { item: "Kategori", total: count(categories?.n) },
    { item: "Hidangan dijual", total: count(dishes?.active) },
    { item: "Hidangan dimatikan", total: count(dishes?.inactive) },
    { item: "Hidangan dijual tanpa foto", total: count(dishes?.noPhoto) },
    { item: "Hidangan dijual tanpa harga", total: count(dishes?.noPrice) },
    { item: "Hidangan dijual tanpa kategori", total: count(dishes?.noCategory) },
  ];
  return reportTable({
    id: `menu-status:${today}`,
    title: "Kesiapan menu",
    generatedAt: now.toISOString(),
    range: { from: today, to: today },
    columns: [
      { key: "item", label: "Yang dicek", type: "text" },
      { key: "total", label: "Jumlah", type: "integer" },
    ],
    rows,
    sourceHref: `/admin/m/${slug}/menu`,
  });
}

export const menuStatusTool = defineAgentTool({
  id: "reports_menu_status",
  description: "Kesiapan menu usaha ini: jumlah kategori, hidangan yang dijual, yang dimatikan, dan yang dijual tanpa foto, harga, atau kategori.",
  inputSchema: z.object({}),
  outputSchema: reportTableSchema,
  run: async (_input, context) => buildMenuStatusTable(getDb(), context.merchantId, context.merchantSlug),
});

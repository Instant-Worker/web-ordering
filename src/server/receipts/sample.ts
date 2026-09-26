import "server-only";
import { sql, type Kysely } from "kysely";
import type { ReceiptDocument } from "@/lib/printing/documents";
import { getBrand } from "@/server/brand/read";
import type { DB } from "@/server/db/types";

/**
 * A receipt for the editor's preview, filled from the merchant's own data: its brand, its first store,
 * and up to three of its active dishes at their real prices. Nothing on it is invented except the order
 * itself (number, quantities, cash handed over).
 */
export async function receiptSample(
  db: Kysely<DB>,
  merchantId: string,
  store: { name: string; address: string | null; phone: string | null; footer: string | null } | null,
  cashier: string,
): Promise<ReceiptDocument> {
  const [brand, dishes] = await Promise.all([
    getBrand(db, merchantId),
    // The first dishes of the menu as guests see it, so the preview shows main dishes, not add-ons.
    db
      .selectFrom("dishes as d")
      .innerJoin("category_dishes as cd", "cd.dish_id", "d.id")
      .innerJoin("categories as c", "c.id", "cd.category_id")
      .select(["d.name", "d.base_price"])
      .where("d.merchant_id", "=", merchantId)
      .where("d.deleted_at", "is", null)
      .where("d.is_active", "=", true)
      .where(sql<boolean>`d.base_price > 0`)
      .orderBy("c.sort_order")
      .orderBy("cd.sort_order")
      .orderBy("d.name")
      .limit(6)
      .execute(),
  ]);
  const unique = dishes.filter((d, i) => dishes.findIndex((o) => o.name === d.name) === i).slice(0, 3);
  const lines = unique.length ? unique.map((d, i) => ({ name: d.name, price: Number(d.base_price), qty: i === 0 ? 2 : 1 })) : [{ name: "Menu contoh", price: 25_000, qty: 1 }];
  const items = lines.map((l) => ({ qty: l.qty, name: l.name, unitPrice: l.price, lineTotal: l.price * l.qty, note: null, options: [] }));
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const tendered = Math.ceil(subtotal / 50_000) * 50_000;
  return {
    kind: "receipt",
    merchantName: brand?.name ?? "",
    storeName: store?.name ?? "",
    address: store?.address ?? null,
    phone: store?.phone ?? null,
    footer: store?.footer ?? null,
    headerText: brand?.receiptHeader ?? null,
    instagram: brand?.instagram ?? null,
    tagline: brand?.tagline ?? null,
    tiktok: brand?.tiktok ?? null,
    whatsapp: brand?.whatsapp ? `0${brand.whatsapp.slice(2)}` : null,
    website: brand?.websiteUrl ? brand.websiteUrl.replace(/^https:\/\//, "").replace(/\/$/, "") : null,
    reprint: false,
    orderNo: "A001",
    queueNumber: "12",
    channel: "takeaway",
    tableCode: null,
    customerName: "Pelanggan",
    cashier,
    placedAt: new Date().toISOString(),
    items,
    subtotal,
    discounts: [],
    charges: [],
    roundingAmount: 0,
    grandTotal: subtotal,
    payments: [{ method: "Tunai", amount: subtotal, tendered, change: tendered - subtotal, referenceNo: null }],
    paidTotal: subtotal,
    outstanding: 0,
  };
}

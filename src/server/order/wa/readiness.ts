import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { guestLinkChannels } from "@/server/order/menu";
import { ownNumberUp } from "@/server/whatsapp/channels";
import { getWaOrderSettings, sharedNumber } from "./settings";

/**
 * The checklist a new merchant sees in Pengaturan > WhatsApp (ADR-090 part e1, R-WA-18): the WhatsApp number,
 * payment methods, stores and channels, and the menu. Each item is done or not, counted from the merchant's own
 * data on every load; nothing is stored, so it cannot go stale. Every query is scoped by `merchant_id`.
 */

type ReadinessKey = "number" | "payment" | "stores" | "menu";

export interface ReadinessItem {
  key: ReadinessKey;
  label: string;
  done: boolean;
  /** One sentence: what is there, or what is missing. */
  detail: string;
  /** Where in Studio to fix it, relative to the merchant's Studio path. */
  href: string;
}

const count = (n: unknown) => Number(n ?? 0);

export async function getReadiness(db: Kysely<DB>, merchantId: string, slug: string, env: Record<string, string | undefined>, now = new Date()): Promise<ReadinessItem[]> {
  const base = `/admin/m/${slug}`;
  const [settings, shared, own, methods, stores, dishes] = await Promise.all([
    getWaOrderSettings(db, merchantId),
    sharedNumber(db, env),
    // "up" is the picker's own question (an active row, a connected channel, no session reported down), so a number
    // that is active on paper but cannot send does not count.
    db.selectFrom("merchant_wa_numbers").select(["status", ownNumberUp("merchant_wa_numbers.merchant_id", now).as("up")]).where("merchant_id", "=", merchantId).executeTakeFirst(),
    // The merchant has it on and the catalog still keeps it active, as `loadMethodOffers` reads it.
    db
      .selectFrom("merchant_payment_methods as m")
      .innerJoin("payment_methods as p", "p.code", "m.payment_method_code")
      .select((eb) => eb.fn.countAll().as("n"))
      .where("m.merchant_id", "=", merchantId)
      .where("m.is_enabled", "=", true)
      .where("p.is_active", "=", true)
      .executeTakeFirst(),
    // A store counts when it is active, has a code (the guest's PESAN text names it) and a guest can order from its link:
    // the same rule as the store picker (`guestLinkChannels`), so dine in at a table-QR store alone does not count.
    db
      .selectFrom("stores as s")
      .innerJoin("store_channels as c", "c.store_id", "s.id")
      .select(["s.id as store_id", "c.channel", "c.dine_in_mode"])
      .where("s.merchant_id", "=", merchantId)
      .where("s.is_active", "=", true)
      .where("s.deleted_at", "is", null)
      .where("s.code", "<>", "")
      .where("c.channel", "in", ["dine_in", "takeaway"])
      .where("c.is_enabled", "=", true)
      .where("c.guest_ordering", "=", true)
      .execute(),
    db
      .selectFrom("dishes as d")
      .select((eb) => eb.fn.countAll().as("n"))
      .where("d.merchant_id", "=", merchantId)
      .where("d.kind", "=", "item")
      .where("d.is_active", "=", true)
      .where("d.deleted_at", "is", null)
      // A guest cannot order an open-price dish (only the till types its price), as `menu.ts` leaves it off.
      .where("d.is_open_price", "=", false)
      .where((eb) =>
        eb.exists(
          eb.selectFrom("category_dishes as cd").innerJoin("categories as ct", "ct.id", "cd.category_id").select("cd.dish_id").whereRef("cd.dish_id", "=", "d.id").whereRef("ct.merchant_id", "=", "d.merchant_id"),
        ),
      )
      .executeTakeFirst(),
  ]);
  const prefixSet = settings.codePrefix !== null;
  // The merchant's own number comes first, only while it is active; the shared Servana number is the fallback.
  const ownActive = own?.status === "active" && own.up === true;
  const byStore = new Map<string, { channel: string | null; dine_in_mode: string | null }[]>();
  for (const row of stores) byStore.set(row.store_id, [...(byStore.get(row.store_id) ?? []), row]);
  const storeCount = [...byStore.values()].filter((rows) => guestLinkChannels(rows).length > 0).length;
  const methodCount = count(methods?.n);
  const dishCount = count(dishes?.n);
  return [
    {
      key: "number",
      label: "Nomor WhatsApp",
      done: settings.enabled && (ownActive || (prefixSet && shared !== null)),
      detail: ownActive
        ? settings.enabled
          ? "Tamu menerima pesan dari nomor toko Anda yang sudah aktif."
          : "Nomor toko Anda aktif, tetapi saklar order WhatsApp belum menyala. Nyalakan \"Terima pesanan lewat WhatsApp\" di bawah."
        : !shared
          ? "Nomor WhatsApp Servana belum tersambung. Hubungi tim Servana."
          : !prefixSet
            ? "Isi awalan kode toko di bawah supaya nomor Servana tahu pesan ini untuk toko Anda."
            : !settings.enabled
              ? "Saklar order WhatsApp belum menyala. Nyalakan \"Terima pesanan lewat WhatsApp\" di bawah."
              : "Tamu bisa menulis ke nomor Servana dengan awalan kode toko Anda.",
      href: `${base}/kak-servi#wa-settings`,
    },
    {
      key: "payment",
      label: "Metode pembayaran",
      done: methodCount > 0,
      detail: methodCount > 0 ? `${methodCount} metode pembayaran menyala.` : "Belum ada metode pembayaran yang menyala. Nyalakan di Pembayaran, misalnya tunai di kasir.",
      href: `${base}/payments`,
    },
    {
      key: "stores",
      label: "Cabang dan cara pesan",
      done: storeCount > 0,
      detail: storeCount > 0 ? `${storeCount} cabang punya kode dan cara pesan yang menyala.` : "Belum ada cabang aktif dengan kode dan cara pesan (makan di tempat atau bawa pulang) yang menyala.",
      href: `${base}/stores`,
    },
    {
      key: "menu",
      label: "Menu",
      done: dishCount > 0,
      detail: dishCount > 0 ? `${dishCount} menu aktif ada di kategori.` : "Belum ada menu aktif di kategori. Tamu tidak bisa memesan apa pun.",
      href: `${base}/menu`,
    },
  ];
}

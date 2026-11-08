import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { getStoreBrand } from "@/server/brand/read";
import { guestLinkChannels, loadMenuSnapshot } from "@/server/order/menu";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { buildMenuBook, renderMenuBookPage, type MenuBookPageKind } from "./menu-book";

/*
 * Makes and keeps the WhatsApp menu book of one store (ROB-14): read the menu, build the pages, and when what the
 * pages show has changed, draw them, store the pictures and swap the row. Same menu, same book: nothing is drawn.
 * A failure leaves the old pages in place and is written on the row for Studio to show. Every read and write is
 * scoped by `merchant_id` and `store_id`.
 */

export interface StoredPage {
  key: string;
  url: string;
  kind: MenuBookPageKind;
}

export type RefreshOutcome = "rendered" | "unchanged" | "failed" | "skipped";

const MODE_LABEL = { dine_in: "Makan di tempat", takeaway: "Bawa pulang" } as const;

const reason = (error: unknown) => (error instanceof Error ? error.message : "Tidak diketahui").slice(0, 300);

/** Where the pictures of a book live; a new fingerprint is a new folder, so the old pages stay until the row is swapped. */
const pageKey = (merchantId: string, storeId: string, fingerprint: string, index: number) => `menu-books/${merchantId}/${storeId}/${fingerprint.slice(0, 16)}-${index + 1}.png`;

export async function refreshMenuBook(
  db: Kysely<DB>,
  storage: ObjectStorage | null,
  args: { merchantId: string; storeId: string; /** Draw again even when nothing changed (the Studio button). */ force?: boolean; now?: Date },
): Promise<{ outcome: RefreshOutcome; error?: string }> {
  const { merchantId, storeId } = args;
  const now = args.now ?? new Date();
  const store = await db
    .selectFrom("stores")
    .select(["name", "address"])
    .where("id", "=", storeId)
    .where("merchant_id", "=", merchantId)
    .where("is_active", "=", true)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) return { outcome: "skipped" };
  const channels = guestLinkChannels(
    await db.selectFrom("store_channels").select(["channel", "dine_in_mode"]).where("store_id", "=", storeId).where("is_enabled", "=", true).where("guest_ordering", "=", true).execute(),
  );
  if (channels.length === 0) return { outcome: "skipped" };

  const previous = await db.selectFrom("menu_books").selectAll().where("merchant_id", "=", merchantId).where("store_id", "=", storeId).executeTakeFirst();
  const fail = async (message: string) => {
    await db
      .insertInto("menu_books")
      .values({ merchant_id: merchantId, store_id: storeId, status: "failed", error: message, checked_at: now })
      .onConflict((oc) => oc.columns(["merchant_id", "store_id"]).doUpdateSet({ status: "failed", error: message, checked_at: now }))
      .execute();
    return { outcome: "failed" as const, error: message };
  };

  try {
    const brand = await getStoreBrand(db, merchantId, storeId);
    if (!brand) return { outcome: "skipped" };
    const menu = await loadMenuSnapshot(db, merchantId, storeId, channels[0], now);
    const book = buildMenuBook({
      store: { name: store.name, address: store.address, logoUrl: brand.logoUrl },
      palette: brand.palette,
      menu,
      orderModes: channels.map((channel) => MODE_LABEL[channel]),
      hoursText: null,
    });
    if (previous?.status === "ok" && previous.fingerprint === book.fingerprint && !args.force) {
      await db.updateTable("menu_books").set({ checked_at: now }).where("merchant_id", "=", merchantId).where("store_id", "=", storeId).execute();
      return { outcome: "unchanged" };
    }
    if (!storage) return await fail("Penyimpanan gambar belum diatur.");

    const pages: StoredPage[] = [];
    for (const [index, page] of book.pages.entries()) {
      const key = pageKey(merchantId, storeId, book.fingerprint, index);
      const png = await renderMenuBookPage(page);
      await storage.put(key, png as Uint8Array<ArrayBuffer>, "image/png");
      pages.push({ key, url: storage.publicUrl(key), kind: page.kind });
    }
    await db
      .insertInto("menu_books")
      .values({ merchant_id: merchantId, store_id: storeId, fingerprint: book.fingerprint, pages: JSON.stringify(pages), status: "ok", error: null, rendered_at: now, checked_at: now })
      .onConflict((oc) => oc.columns(["merchant_id", "store_id"]).doUpdateSet({ fingerprint: book.fingerprint, pages: JSON.stringify(pages), status: "ok", error: null, rendered_at: now, checked_at: now }))
      .execute();
    // The old pictures go only after the row points at the new ones; a failed delete leaves a stray file, never a broken book.
    const fresh = new Set(pages.map((page) => page.key));
    for (const old of (previous?.pages as StoredPage[] | undefined) ?? []) if (!fresh.has(old.key)) await storage.delete(old.key).catch(() => undefined);
    return { outcome: "rendered" };
  } catch (error) {
    return await fail(reason(error));
  }
}

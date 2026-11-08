import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { getStoreBrand } from "@/server/brand/read";
import { guestLinkChannels, loadMenuSnapshot } from "@/server/order/menu";
import { localClock } from "@/server/stores/hours";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { MENU_BOOK_STYLES, buildMenuBook, renderMenuBookPage, type MenuBookPageKind, type MenuBookStyle } from "./menu-book";
import { loadMenuBookPhotos } from "./menu-book-photos";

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

/** The pages of the branch's latest book, in order; empty when it has none (never made, or the first try failed). */
export async function getMenuBookPages(db: Kysely<DB>, merchantId: string, storeId: string): Promise<StoredPage[]> {
  const row = await db.selectFrom("menu_books").select("pages").where("merchant_id", "=", merchantId).where("store_id", "=", storeId).executeTakeFirst();
  return ((row?.pages as StoredPage[] | undefined) ?? []).filter((page) => typeof page.url === "string" && page.url.startsWith("https://"));
}

export interface MenuBookSetting {
  style: MenuBookStyle;
  featuredDishId: string | null;
}

/** The branch's style; a branch that never chose has style "a", the dotted list. */
export async function getMenuBookSetting(db: Kysely<DB>, merchantId: string, storeId: string): Promise<MenuBookSetting> {
  const row = await db.selectFrom("menu_book_settings").select(["style", "featured_dish_id"]).where("merchant_id", "=", merchantId).where("store_id", "=", storeId).executeTakeFirst();
  return { style: (row?.style as MenuBookStyle | undefined) ?? "a", featuredDishId: row?.featured_dish_id ?? null };
}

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
    await db.selectFrom("store_channels as c")
      .innerJoin("stores as s", "s.id", "c.store_id")
      .select(["c.channel", "c.dine_in_mode"])
      .where("s.merchant_id", "=", merchantId)
      .where("c.store_id", "=", storeId)
      .where("c.is_enabled", "=", true)
      .where("c.guest_ordering", "=", true)
      .execute(),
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
    const setting = await getMenuBookSetting(db, merchantId, storeId);
    const book = buildMenuBook({
      store: { name: store.name, address: store.address, logoUrl: brand.logoUrl },
      palette: brand.palette,
      menu,
      orderModes: channels.map((channel) => MODE_LABEL[channel]),
      hoursText: null,
      style: setting.style,
      featuredItemId: setting.featuredDishId,
    });
    if (previous?.status === "ok" && previous.fingerprint === book.fingerprint && !args.force) {
      await db.updateTable("menu_books").set({ checked_at: now }).where("merchant_id", "=", merchantId).where("store_id", "=", storeId).execute();
      return { outcome: "unchanged" };
    }
    if (!storage) return await fail("Penyimpanan gambar belum diatur.");

    const assets = { photos: await loadMenuBookPhotos(storage, book.photoUrls), accent: brand.palette.accent };
    const pages: StoredPage[] = [];
    for (const [index, page] of book.pages.entries()) {
      const key = pageKey(merchantId, storeId, book.fingerprint, index);
      const png = await renderMenuBookPage(page, assets);
      await storage.put(key, png as Uint8Array<ArrayBuffer>, "image/png");
      pages.push({ key, url: storage.publicUrl(key), kind: page.kind });
    }
    await db
      .insertInto("menu_books")
      .values({ merchant_id: merchantId, store_id: storeId, fingerprint: book.fingerprint, pages: JSON.stringify(pages), status: "ok", error: null, rendered_at: now, checked_at: now })
      .onConflict((oc) => oc.columns(["merchant_id", "store_id"]).doUpdateSet({ fingerprint: book.fingerprint, pages: JSON.stringify(pages), status: "ok", error: null, rendered_at: now, checked_at: now }))
      .execute();
    // The old pictures go only after the row points at the new ones; a failed delete leaves a stray file, never a broken book.
    // Read the row again: a refresh that ran at the same time may have swapped in pages of its own, and those must stay.
    const current = await db.selectFrom("menu_books").select("pages").where("merchant_id", "=", merchantId).where("store_id", "=", storeId).executeTakeFirst();
    const keep = new Set([...pages, ...((current?.pages as StoredPage[] | undefined) ?? [])].map((page) => page.key));
    for (const old of (previous?.pages as StoredPage[] | undefined) ?? []) if (!keep.has(old.key)) await storage.delete(old.key).catch(() => undefined);
    return { outcome: "rendered" };
  } catch (error) {
    return await fail(reason(error));
  }
}

/** The hour a store's book is made each day, in the store's own time zone (owner, 8 Nov 2026). */
const DAILY_MINUTE = 6 * 60;
/** A failed try waits this long before the tick tries again. */
const RETRY_MS = 30 * 60_000;
/** At most this many books are made in one tick, so a deployment with many stores spreads the work over minutes. */
const PER_TICK = 3;

/**
 * The daily job, called by the minute tick: from 06:00 local time, each store of a merchant that takes orders by
 * WhatsApp gets one check a day. The check draws only when the menu changed (`refreshMenuBook`).
 */
export async function refreshDueMenuBooks(db: Kysely<DB>, storage: ObjectStorage | null, now: Date, limit = PER_TICK): Promise<{ checked: number; rendered: number; failed: number }> {
  const stores = await db
    .selectFrom("stores as s")
    .innerJoin("wa_order_settings as w", "w.merchant_id", "s.merchant_id")
    .leftJoin("menu_books as b", (join) => join.onRef("b.store_id", "=", "s.id").onRef("b.merchant_id", "=", "s.merchant_id"))
    .select(["s.id as store_id", "s.merchant_id", "s.timezone", "b.checked_at", "b.status"])
    .where("w.enabled", "=", true)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    // A store with no way for guests to order has nothing to send, and no row to say it was checked: leave it out, or it would be due every minute.
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("store_channels as c")
          .select("c.store_id")
          .whereRef("c.store_id", "=", "s.id")
          .where("c.is_enabled", "=", true)
          .where("c.guest_ordering", "=", true)
          .where((cb) => cb.or([cb("c.channel", "=", "takeaway"), cb.and([cb("c.channel", "=", "dine_in"), cb("c.dine_in_mode", "=", "counter")])])),
      ),
    )
    .execute();
  const due = stores.filter((store) => {
    const clock = localClock(now, store.timezone);
    if (clock.minute < DAILY_MINUTE) return false;
    if (!store.checked_at) return true;
    if (store.status === "failed") return now.getTime() - store.checked_at.getTime() >= RETRY_MS;
    return localClock(store.checked_at, store.timezone).date !== clock.date;
  });
  const report = { checked: 0, rendered: 0, failed: 0 };
  for (const store of due.slice(0, limit)) {
    const result = await refreshMenuBook(db, storage, { merchantId: store.merchant_id, storeId: store.store_id, now });
    report.checked += 1;
    if (result.outcome === "rendered") report.rendered += 1;
    if (result.outcome === "failed") report.failed += 1;
  }
  return report;
}

export interface MenuBookView {
  storeId: string;
  storeName: string;
  /** No book yet (never made, or the first try failed). */
  pages: StoredPage[];
  status: "none" | "ok" | "failed";
  /** The last check found nothing new, so the book from `renderedAt` is still the one guests get. */
  unchanged: boolean;
  error: string | null;
  renderedAt: Date | null;
  checkedAt: Date | null;
  style: MenuBookStyle;
  featuredDishId: string | null;
}

/** What Studio lists: one entry per active store guests can order from, with its latest book. */
export async function listMenuBooks(db: Kysely<DB>, merchantId: string): Promise<MenuBookView[]> {
  const rows = await db
    .selectFrom("stores as s")
    .leftJoin("menu_books as b", (join) => join.onRef("b.store_id", "=", "s.id").onRef("b.merchant_id", "=", "s.merchant_id"))
    .leftJoin("menu_book_settings as t", (join) => join.onRef("t.store_id", "=", "s.id").onRef("t.merchant_id", "=", "s.merchant_id"))
    .select(["s.id as store_id", "s.name", "b.pages", "b.status", "b.error", "b.rendered_at", "b.checked_at", "t.style", "t.featured_dish_id"])
    .where("s.merchant_id", "=", merchantId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("store_channels as c")
          .select("c.store_id")
          .whereRef("c.store_id", "=", "s.id")
          .where("c.is_enabled", "=", true)
          .where("c.guest_ordering", "=", true)
          .where((cb) => cb.or([cb("c.channel", "=", "takeaway"), cb.and([cb("c.channel", "=", "dine_in"), cb("c.dine_in_mode", "=", "counter")])])),
      ),
    )
    .orderBy("s.name")
    .execute();
  return rows.map((row) => ({
    storeId: row.store_id,
    storeName: row.name,
    pages: (row.pages as StoredPage[] | null) ?? [],
    status: row.status === "ok" || row.status === "failed" ? row.status : "none",
    unchanged: row.status === "ok" && row.rendered_at !== null && row.checked_at !== null && row.checked_at.getTime() > row.rendered_at.getTime(),
    error: row.error,
    renderedAt: row.rendered_at,
    checkedAt: row.checked_at,
    style: (row.style as MenuBookStyle | null) ?? "a",
    featuredDishId: row.featured_dish_id,
  }));
}

export interface MenuBookChoices {
  /** Dishes on the menu, and how many of them have a photo. */
  dishCount: number;
  photoCount: number;
  /** The dishes with a photo, for style D's large dish. */
  featured: { id: string; name: string }[];
}

/** What Studio needs to pick a style: how many dishes have a photo, and which could be the large one. */
export async function loadMenuBookChoices(db: Kysely<DB>, merchantId: string): Promise<MenuBookChoices> {
  const rows = await db
    .selectFrom("dishes as d")
    .select(["d.id", "d.name", (eb) => eb.exists(eb.selectFrom("dish_images as i").select("i.id").whereRef("i.dish_id", "=", "d.id")).as("has_photo")])
    .where("d.merchant_id", "=", merchantId)
    .where("d.kind", "=", "item")
    .where("d.is_active", "=", true)
    .where("d.deleted_at", "is", null)
    .where((eb) => eb.exists(eb.selectFrom("category_dishes as cd").innerJoin("categories as c", "c.id", "cd.category_id").select("cd.dish_id").whereRef("cd.dish_id", "=", "d.id").where("c.merchant_id", "=", merchantId)))
    .orderBy("d.name")
    .execute();
  const withPhoto = rows.filter((row) => row.has_photo);
  return { dishCount: rows.length, photoCount: withPhoto.length, featured: withPhoto.slice(0, 300).map((row) => ({ id: row.id, name: row.name })) };
}

/** Saves a branch's style. The large dish must be a photographed dish of this merchant; anything else is dropped. */
export async function saveMenuBookSetting(db: Kysely<DB>, merchantId: string, storeId: string, input: { style: string; featuredDishId: string | null }, now: Date = new Date()): Promise<{ ok: true } | { ok: false; error: string }> {
  const style = MENU_BOOK_STYLES.find((value) => value === input.style);
  if (!style) return { ok: false, error: "Gaya buku menu tidak dikenal. Pilih dari daftar." };
  const store = await db.selectFrom("stores").select("id").where("id", "=", storeId).where("merchant_id", "=", merchantId).where("deleted_at", "is", null).executeTakeFirst();
  if (!store) return { ok: false, error: "Cabang tidak ditemukan." };
  let featured: string | null = null;
  if (style === "d" && input.featuredDishId) {
    const dish = await db
      .selectFrom("dishes as d")
      .select("d.id")
      .where("d.id", "=", input.featuredDishId)
      .where("d.merchant_id", "=", merchantId)
      .where("d.kind", "=", "item")
      .where((eb) => eb.exists(eb.selectFrom("dish_images as i").select("i.id").whereRef("i.dish_id", "=", "d.id")))
      .executeTakeFirst();
    if (!dish) return { ok: false, error: "Menu unggulan harus menu yang punya foto." };
    featured = dish.id;
  }
  await db
    .insertInto("menu_book_settings")
    .values({ merchant_id: merchantId, store_id: storeId, style, featured_dish_id: featured, updated_at: now })
    .onConflict((oc) => oc.columns(["merchant_id", "store_id"]).doUpdateSet({ style, featured_dish_id: featured, updated_at: now }))
    .execute();
  return { ok: true };
}

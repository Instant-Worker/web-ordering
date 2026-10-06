import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bannerPhase, localMinute, parseLocalDateTime, zoneLabel } from "@/lib/banners/schedule";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { isMediaKey } from "@/server/storage/media";

vi.mock("server-only", () => ({}));

const { processBannerImage } = await import("@/server/banners/images");
const banners = await import("@/server/banners/service");
const config = await import("@/server/stores/config");

const jpeg = async (width: number, height: number) =>
  new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "#c99b6d" } }).jpeg().toBuffer());

describe("banner schedule", () => {
  const schedule = { startsAt: "2026-10-10T08:00", endsAt: "2026-10-17T22:00" };

  it("is scheduled before the start, running from the start minute, and ended from the end minute", () => {
    expect(bannerPhase(schedule, "2026-10-10T07:59")).toBe("scheduled");
    expect(bannerPhase(schedule, "2026-10-10T08:00")).toBe("active");
    expect(bannerPhase(schedule, "2026-10-17T21:59")).toBe("active");
    expect(bannerPhase(schedule, "2026-10-17T22:00")).toBe("ended");
    expect(bannerPhase(schedule, "2027-01-01T00:00")).toBe("ended");
  });

  it("runs without an end until it is turned off", () => {
    expect(bannerPhase({ startsAt: "2026-10-10T08:00", endsAt: null }, "2030-01-01T00:00")).toBe("active");
  });

  it("reads one instant in each store's own zone", () => {
    // 16:30 UTC is 23:30 in Jakarta and already 00:30 the next day in Makassar.
    const now = new Date("2026-10-09T16:30:00Z");
    expect(localMinute(now, "Asia/Jakarta")).toBe("2026-10-09T23:30");
    expect(localMinute(now, "Asia/Makassar")).toBe("2026-10-10T00:30");
    const midnight = { startsAt: "2026-10-10T00:00", endsAt: null };
    expect(bannerPhase(midnight, localMinute(now, "Asia/Jakarta"))).toBe("scheduled");
    expect(bannerPhase(midnight, localMinute(now, "Asia/Makassar"))).toBe("active");
    expect(zoneLabel("Asia/Makassar")).toBe("WITA");
  });

  it("accepts only real calendar minutes", () => {
    expect(parseLocalDateTime("2026-10-10T08:00")).toBe("2026-10-10T08:00");
    expect(parseLocalDateTime("2026-10-10T08:00:59")).toBe("2026-10-10T08:00");
    expect(parseLocalDateTime("2026-02-30T08:00")).toBeNull();
    expect(parseLocalDateTime("2026-10-10T24:00")).toBeNull();
    expect(parseLocalDateTime("10/10/2026 08:00")).toBeNull();
    expect(parseLocalDateTime("")).toBeNull();
  });
});

describe("banner input", () => {
  const base = { name: "Promo Gajian", startsAt: "2026-10-25T10:00", endsAt: "2026-10-28T22:00", storeScope: "all", link: "none", sortOrder: "1", isActive: "on" };

  it("cleans the form into a banner", () => {
    const input = banners.parseBannerInput({ ...base, name: "  Promo   Gajian " });
    expect(input).toMatchObject({ name: "Promo Gajian", allStores: true, storeIds: [], link: null, sortOrder: 1, isActive: true });
    const dish = banners.parseBannerInput({ ...base, link: "dish:6f1c2b9e-1d1a-4c55-9a51-2b6b1f0b8a11", isActive: undefined });
    expect(dish.link).toEqual({ kind: "dish", id: "6f1c2b9e-1d1a-4c55-9a51-2b6b1f0b8a11" });
    expect(dish.isActive).toBe(false);
    expect(banners.parseBannerInput({ ...base, endsAt: "" }).endsAt).toBeNull();
  });

  it("refuses what the database would refuse, with a message staff can act on", () => {
    expect(() => banners.parseBannerInput({ ...base, name: " " })).toThrow(/nama/);
    expect(() => banners.parseBannerInput({ ...base, name: "x".repeat(81) })).toThrow(/80/);
    expect(() => banners.parseBannerInput({ ...base, startsAt: "" })).toThrow(/mulai/);
    expect(() => banners.parseBannerInput({ ...base, endsAt: "2026-10-25T10:00" })).toThrow(/setelah/);
    expect(() => banners.parseBannerInput({ ...base, endsAt: "besok" })).toThrow(/selesai/);
    expect(() => banners.parseBannerInput({ ...base, storeScope: "selected", storeIds: [] })).toThrow(/toko/);
    expect(() => banners.parseBannerInput({ ...base, storeScope: "selected", storeIds: ["1; drop"] })).toThrow(/Toko/);
    expect(() => banners.parseBannerInput({ ...base, link: "url:https://x.test" })).toThrow(/Tujuan/);
    expect(() => banners.parseBannerInput({ ...base, sortOrder: "1.5" })).toThrow(/Urutan/);
  });
});

describe("banner images", () => {
  it("keeps the whole picture as WebP, no larger than 1600 px", async () => {
    const out = await processBannerImage(await jpeg(2400, 1200));
    expect(out.contentType).toBe("image/webp");
    expect([out.width, out.height]).toEqual([1600, 800]);
    const square = await processBannerImage(await jpeg(500, 500));
    expect([square.width, square.height]).toEqual([500, 500]);
  });

  it("refuses pictures under 500×500, SVG, oversize and unreadable files", async () => {
    await expect(processBannerImage(await jpeg(1200, 499))).rejects.toThrow(/minimal 500×500 px\. Gambar ini 1200×499/);
    await expect(processBannerImage(await jpeg(499, 800))).rejects.toThrow(/minimal 500×500/);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"></svg>');
    await expect(processBannerImage(svg)).rejects.toThrow(/SVG/);
    await expect(processBannerImage(new Uint8Array(6 * 1024 * 1024))).rejects.toThrow(/5 MB/);
    await expect(processBannerImage(new Uint8Array([1, 2, 3]))).rejects.toThrow(/bukan gambar/);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("banners against PostgreSQL", () => {
  let db: Kysely<DB>;
  type Actor = { merchantId: string; membershipId: string | null };
  let owner: Actor;
  let limited: Actor;
  let other: Actor;
  let tebet: string;
  let makassar: string;
  let otherStore: string;
  let dishId: string;
  let categoryId: string;
  let otherDishId: string;
  const files = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  const storage = {
    async put(key: string, body: Uint8Array) {
      files.set(key, body);
    },
    async delete(key: string) {
      deleted.push(key);
      files.delete(key);
    },
    read: async () => null,
    publicUrl: (key: string) => `https://files.test/${key}`,
    keyFromUrl: (url: string) => (url.startsWith("https://files.test/") ? url.slice(19) : null),
  };
  const input = (overrides: Partial<Parameters<typeof banners.parseBannerInput>[0]> = {}) =>
    banners.parseBannerInput({ name: "Promo Gajian", startsAt: "2026-10-10T00:00", endsAt: "2026-10-17T00:00", storeScope: "all", isActive: "on", ...overrides });
  // 23:30 in Jakarta, 00:30 the next day in Makassar.
  const lateFriday = new Date("2026-10-09T16:30:00Z");
  const midWeek = new Date("2026-10-13T05:00:00Z");

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const [a, b] = await db
      .insertInto("merchants")
      .values([
        { name: "Nostro Cafe", slug: "nostro-cafe", status: "active" },
        { name: "Kopi Lain", slug: "kopi-lain", status: "active" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const store = (code: string, name: string, timezone: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone, isActive: true });
    tebet = await config.createStore(db, owner, store("TBT", "Nostro Cafe Tebet", "Asia/Jakarta"));
    makassar = await config.createStore(db, owner, store("MKS", "Nostro Cafe Makassar", "Asia/Makassar"));
    otherStore = await config.createStore(db, other, store("KL1", "Kopi Lain Senopati", "Asia/Jakarta"));

    const [dish, otherDish] = await db
      .insertInto("dishes")
      .values([
        { merchant_id: a.id, name: "Kopi Susu Gula Aren", base_price: 28000, kind: "item" },
        { merchant_id: b.id, name: "Es Kopi Lain", base_price: 25000, kind: "item" },
      ])
      .returning("id")
      .execute();
    dishId = dish.id;
    otherDishId = otherDish.id;
    categoryId = (await db.insertInto("categories").values({ merchant_id: a.id, name: "Coffee" }).returning("id").executeTakeFirstOrThrow()).id;

    const user = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer Tebet" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: tebet }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("creates a banner with its image in the merchant's folder and audits it", async () => {
    await expect(banners.saveBanner(db, storage, owner, null, input(), null)).rejects.toThrow(/Pilih gambar/);
    await expect(banners.saveBanner(db, storage, owner, null, input(), await jpeg(800, 400))).rejects.toThrow(/minimal 500/);
    expect(files.size).toBe(0);

    const id = await banners.saveBanner(db, storage, owner, null, input({ link: `dish:${dishId}` }), await jpeg(1600, 800));
    const banner = await banners.getBanner(db, owner, id, midWeek);
    expect(banner).toMatchObject({ name: "Promo Gajian", startsAt: "2026-10-10T00:00", endsAt: "2026-10-17T00:00", allStores: true, status: "active", link: { kind: "dish", id: dishId } });
    const key = banner!.imageUrl.replace("https://files.test/", "");
    expect(key.startsWith(`merchants/${owner.merchantId}/banners/`)).toBe(true);
    expect(isMediaKey(key)).toBe(true);
    expect(files.has(key)).toBe(true);
    const log = await db.selectFrom("settings_audit_log").select("table_name").where("record_id", "=", id).execute();
    expect(log.map((row) => row.table_name)).toEqual(["menu_banners"]);
  });

  it("shows guests only running banners aimed at their store, in that store's zone", async () => {
    // Everything before here is cleared so the counts below are this test's own.
    await db.deleteFrom("menu_banners").execute();
    const save = (overrides: Parameters<typeof input>[0], name: string) =>
      jpeg(600, 600).then((image) => banners.saveBanner(db, storage, owner, null, input({ ...overrides, name }), image));
    await save({ startsAt: "2026-10-10T00:00", endsAt: "" }, "Mulai tengah malam");
    await save({ startsAt: "2026-10-01T00:00", endsAt: "2026-10-05T00:00" }, "Sudah selesai");
    await save({ startsAt: "2026-10-01T00:00", isActive: undefined }, "Dimatikan");
    await save({ startsAt: "2026-10-01T00:00", storeScope: "selected", storeIds: [makassar], sortOrder: "2" }, "Khusus Makassar");
    await save({ startsAt: "2026-10-01T00:00", storeScope: "selected", storeIds: [tebet], sortOrder: "1", link: `category:${categoryId}` }, "Khusus Tebet");

    const names = async (storeId: string, now: Date) => (await banners.loadGuestBanners(db, owner.merchantId, storeId, now)).map((b) => b.name);
    // Late Friday: midnight has not come in Jakarta but has in Makassar.
    expect(await names(tebet, lateFriday)).toEqual(["Khusus Tebet"]);
    expect(await names(makassar, lateFriday)).toEqual(["Mulai tengah malam", "Khusus Makassar"]);
    expect(await names(tebet, midWeek)).toEqual(["Mulai tengah malam", "Khusus Tebet"]);

    const [tebetBanner] = await banners.loadGuestBanners(db, owner.merchantId, tebet, lateFriday);
    // Only what the guest page needs leaves the server.
    expect(Object.keys(tebetBanner).sort()).toEqual(["id", "imageUrl", "link", "name"]);
    expect(tebetBanner.link).toEqual({ kind: "category", id: categoryId });

    const list = await banners.listBanners(db, owner, lateFriday);
    const status = Object.fromEntries(list.map((b) => [b.name, b.status]));
    expect(status).toEqual({
      // Every store: already running in Makassar, so it counts as running.
      "Mulai tengah malam": "active",
      "Sudah selesai": "ended",
      Dimatikan: "off",
      "Khusus Tebet": "active",
      "Khusus Makassar": "active",
    });
    expect(list.find((b) => b.name === "Khusus Makassar")?.timeZone).toBe("Asia/Makassar");
    expect(list.find((b) => b.name === "Khusus Tebet")?.timeZone).toBe("Asia/Jakarta");
    expect(list.find((b) => b.name === "Mulai tengah malam")?.timeZone).toBeNull();
    // Before midnight anywhere it is still scheduled.
    const earlier = await banners.listBanners(db, owner, new Date("2026-10-09T15:00:00Z"));
    expect(earlier.find((b) => b.name === "Mulai tengah malam")?.status).toBe("scheduled");
  });

  it("keeps each merchant's banners, stores and dishes apart", async () => {
    // Another merchant's store shows none of Nostro's banners, even one aimed at every store.
    expect(await banners.loadGuestBanners(db, other.merchantId, otherStore, midWeek)).toEqual([]);
    // Asking for Nostro's store under the other merchant returns nothing.
    expect(await banners.loadGuestBanners(db, other.merchantId, tebet, midWeek)).toEqual([]);
    expect(await banners.listBanners(db, other, midWeek)).toEqual([]);

    const [nostroBanner] = await banners.listBanners(db, owner, midWeek);
    expect(await banners.getBanner(db, other, nostroBanner.id, midWeek)).toBeNull();
    await expect(banners.saveBanner(db, storage, other, nostroBanner.id, input(), null)).rejects.toThrow(/tidak ditemukan/);
    await expect(banners.deleteBanner(db, storage, other, nostroBanner.id)).rejects.toThrow(/tidak ditemukan/);
    await expect(banners.saveBanner(db, storage, other, null, input({ storeScope: "selected", storeIds: [tebet] }), await jpeg(600, 600))).rejects.toThrow(/Toko tidak ditemukan/);
    await expect(banners.saveBanner(db, storage, owner, null, input({ link: `dish:${otherDishId}` }), await jpeg(600, 600))).rejects.toThrow(/Dish tujuan/);
    await expect(banners.saveBanner(db, storage, other, null, input({ link: `category:${categoryId}` }), await jpeg(600, 600))).rejects.toThrow(/Kategori tujuan/);
  });

  it("lets staff limited to a store manage only banners for their stores", async () => {
    const list = await banners.listBanners(db, limited, midWeek);
    // They see what runs at Tebet (including every-store banners) but not the Makassar-only one.
    expect(list.map((b) => b.name)).not.toContain("Khusus Makassar");
    expect(list.find((b) => b.name === "Khusus Tebet")?.editable).toBe(true);
    expect(list.find((b) => b.name === "Mulai tengah malam")?.editable).toBe(false);

    await expect(banners.saveBanner(db, storage, limited, null, input(), await jpeg(600, 600))).rejects.toThrow(/toko tertentu/);
    await expect(banners.saveBanner(db, storage, limited, null, input({ storeScope: "selected", storeIds: [makassar] }), await jpeg(600, 600))).rejects.toThrow(/tidak mengelola/);
    const everyStore = list.find((b) => b.name === "Mulai tengah malam")!;
    await expect(banners.deleteBanner(db, storage, limited, everyStore.id)).rejects.toThrow(/toko lain/);

    const id = await banners.saveBanner(db, storage, limited, null, input({ name: "Tebet saja", storeScope: "selected", storeIds: [tebet] }), await jpeg(600, 600));
    expect((await banners.getBanner(db, limited, id, midWeek))?.storeIds).toEqual([tebet]);
  });

  it("replaces the image and deletes the old file only after the change is saved, and on delete", async () => {
    const id = await banners.saveBanner(db, storage, owner, null, input({ name: "Ganti gambar" }), await jpeg(600, 600));
    const first = (await banners.getBanner(db, owner, id, midWeek))!.imageUrl.replace("https://files.test/", "");

    // A refused edit keeps the old file and removes the new one.
    const before = files.size;
    await expect(banners.saveBanner(db, storage, owner, id, input({ storeScope: "selected", storeIds: [otherStore] }), await jpeg(700, 700))).rejects.toThrow(/Toko/);
    expect(files.size).toBe(before);
    expect(files.has(first)).toBe(true);

    await banners.saveBanner(db, storage, owner, id, input({ name: "Ganti gambar", storeScope: "selected", storeIds: [tebet, makassar] }), await jpeg(700, 700));
    const second = (await banners.getBanner(db, owner, id, midWeek))!;
    expect(second.storeIds.sort()).toEqual([tebet, makassar].sort());
    expect(deleted).toContain(first);

    // Saving without a new file keeps the image.
    await banners.saveBanner(db, storage, owner, id, input({ name: "Ganti gambar lagi" }), null);
    const third = (await banners.getBanner(db, owner, id, midWeek))!;
    expect(third.imageUrl).toBe(second.imageUrl);
    expect(third.allStores).toBe(true);
    expect(await db.selectFrom("menu_banner_stores").select("store_id").where("banner_id", "=", id).execute()).toEqual([]);

    await banners.deleteBanner(db, storage, owner, id);
    expect(await banners.getBanner(db, owner, id, midWeek)).toBeNull();
    expect(deleted).toContain(third.imageUrl.replace("https://files.test/", ""));
  });

  it("refuses rows that break the banner's checks even outside the app", async () => {
    const values = { merchant_id: owner.merchantId, name: "x", image_url: "u", image_key: "k", image_width: 600, image_height: 600, starts_at: "2026-10-10T10:00" };
    await expect(db.insertInto("menu_banners").values({ ...values, ends_at: "2026-10-10T09:00" }).execute()).rejects.toThrow(/check/i);
    await expect(db.insertInto("menu_banners").values({ ...values, name: "  " }).execute()).rejects.toThrow(/check/i);
    await expect(db.insertInto("menu_banners").values({ ...values, link_dish_id: dishId, link_category_id: categoryId }).execute()).rejects.toThrow(/check/i);
  });
});

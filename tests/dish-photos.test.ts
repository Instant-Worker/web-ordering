import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { isMediaKey } from "@/server/storage/media";
import type { ObjectStorage } from "@/server/storage/object-storage";

vi.mock("server-only", () => ({}));

const { MenuError, createDish, deleteDish } = await import("@/server/menu/service");
const { deleteAllDishPhotos, deleteDishPhoto, listDishPhotos, setPrimaryDishPhoto, uploadDishPhoto } = await import("@/server/menu/photos");

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

class MemoryStorage implements ObjectStorage {
  files = new Map<string, Uint8Array>();
  failPut = false;
  /** When set, the next put waits here, so a test can act while an upload is in flight. */
  hold: { reached: () => void; release: Promise<void> } | null = null;
  async put(key: string, body: Uint8Array) {
    if (this.failPut) throw new Error("storage down");
    const hold = this.hold;
    if (hold) {
      this.hold = null;
      hold.reached();
      await hold.release;
    }
    this.files.set(key, body);
  }
  async delete(key: string) {
    this.files.delete(key);
  }
  async read(key: string) {
    const file = this.files.get(key);
    return file ? new Response(new Uint8Array(file)) : null;
  }
  publicUrl(key: string) {
    return `https://img.test/${key}`;
  }
  keyFromUrl(url: string) {
    return url.startsWith("https://img.test/") ? url.slice("https://img.test/".length) : null;
  }
}

describe.skipIf(!testDatabaseUrl)("dish photos against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let storage: MemoryStorage;
  let photo: Uint8Array;

  const newDish = (name: string) =>
    createDish(db, actor, { name, description: null, kind: "item", basePrice: 0, sku: null, plu: null, isActive: true }, []);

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
        { name: "Cafe A", slug: "cafe-a" },
        { name: "Cafe B", slug: "cafe-b" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    actor = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    photo = new Uint8Array(
      await sharp({ create: { width: 900, height: 600, channels: 3, background: "#b07830" } }).jpeg().toBuffer(),
    );
  });

  beforeEach(() => {
    storage = new MemoryStorage();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("stores the photo and makes the first one the main photo", async () => {
    const dishId = await newDish("Nasi Goreng");
    const first = await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });
    const second = await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: false });

    const photos = await listDishPhotos(db, actor.merchantId, dishId);
    expect(photos.map((p) => [p.id, p.isPrimary])).toEqual([
      [first, true],
      [second, false],
    ]);
    expect(storage.files.size).toBe(2);
    expect(photos[0].url).toMatch(new RegExp(`^https://img.test/merchants/${actor.merchantId}/dishes/${dishId}/.+\\.webp$`));
    const audit = await db.selectFrom("settings_audit_log").select("record_id").where("table_name", "=", "dish_images").execute();
    expect(audit.map((row) => row.record_id)).toEqual(expect.arrayContaining([first, second]));
  });

  it("moves the main photo, and promotes the next one when the main photo is deleted", async () => {
    const dishId = await newDish("Es Teh");
    const a = await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });
    const b = await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });
    const c = await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });

    await setPrimaryDishPhoto(db, actor, c);
    expect((await listDishPhotos(db, actor.merchantId, dishId)).find((p) => p.isPrimary)?.id).toBe(c);

    await deleteDishPhoto(db, storage, actor, c);
    const left = await listDishPhotos(db, actor.merchantId, dishId);
    expect(left.map((p) => [p.id, p.isPrimary])).toEqual([
      [a, true],
      [b, false],
    ]);
    expect(storage.files.size).toBe(2);
  });

  it("refuses a seventh photo without leaving its file behind", async () => {
    const dishId = await newDish("Kopi Susu");
    for (let i = 0; i < 6; i++) await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });
    await expect(uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true })).rejects.toThrow(MenuError);
    expect(storage.files.size).toBe(6);
  });

  it("writes no row when storage refuses the file", async () => {
    const dishId = await newDish("Roti Bakar");
    storage.failPut = true;
    await expect(uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true })).rejects.toThrow("storage down");
    expect(await listDishPhotos(db, actor.merchantId, dishId)).toEqual([]);
  });

  it("keeps another merchant's photos out of reach", async () => {
    const dishId = await newDish("Mie Ayam");
    const photoId = await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });

    await expect(uploadDishPhoto(db, storage, other, dishId, photo, { tidy: true })).rejects.toThrow(MenuError);
    await expect(setPrimaryDishPhoto(db, other, photoId)).rejects.toThrow(MenuError);
    await expect(deleteDishPhoto(db, storage, other, photoId)).rejects.toThrow(MenuError);
    expect(await listDishPhotos(db, other.merchantId, dishId)).toEqual([]);
    expect(storage.files.size).toBe(1);
  });

  it("stores an animation with its still frame and deletes both", async () => {
    const dishId = await newDish("Es Kopi Gif");
    const frame = (color: string) => sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).png().toBuffer();
    const gif = new Uint8Array(
      await sharp([await frame("#ff0000"), await frame("#00ff00")], { join: { animated: true } }).gif({ delay: [200, 200] }).toBuffer(),
    );
    const photoId = await uploadDishPhoto(db, storage, actor, dishId, gif, { tidy: true });

    const row = await db.selectFrom("dish_images").select(["url", "still_url", "is_animated"]).where("id", "=", photoId).executeTakeFirstOrThrow();
    expect(row.is_animated).toBe(true);
    expect(row.still_url).toBe(row.url.replace(/\.webp$/, ".still.webp"));
    expect(storage.files.size).toBe(2);
    // Both files must be servable through /media, or the guest menu shows a broken still (#64).
    for (const key of storage.files.keys()) expect(isMediaKey(key), key).toBe(true);

    await deleteDishPhoto(db, storage, actor, photoId);
    expect(storage.files.size).toBe(0);
  });

  it("removes a deleted dish's photos and files, and leaves a live dish alone", async () => {
    const dishId = await newDish("Dihapus");
    await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });
    await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: false });
    const live = await newDish("Masih Dijual");
    await uploadDishPhoto(db, storage, actor, live, photo, { tidy: true });

    await deleteAllDishPhotos(db, storage, actor, live);
    expect(await listDishPhotos(db, actor.merchantId, live)).toHaveLength(1);

    await deleteDish(db, actor, dishId);
    await deleteAllDishPhotos(db, storage, other, dishId);
    expect(storage.files.size).toBe(3);
    await deleteAllDishPhotos(db, storage, actor, dishId);
    expect(await listDishPhotos(db, actor.merchantId, dishId)).toEqual([]);
    expect(storage.files.size).toBe(1);
  });

  it("keeps one main photo when the only photo is deleted during an upload", async () => {
    const dishId = await newDish("Pisang Goreng");
    const only = await uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });
    // The upload is held while its file is being stored; the delete lands in that gap.
    let reached!: () => void;
    let release!: () => void;
    const inFlight = new Promise<void>((resolve) => (reached = resolve));
    storage.hold = { reached, release: new Promise<void>((resolve) => (release = resolve)) };
    const upload = uploadDishPhoto(db, storage, actor, dishId, photo, { tidy: true });
    await inFlight;
    await deleteDishPhoto(db, storage, actor, only);
    release();
    await upload;
    const photos = await listDishPhotos(db, actor.merchantId, dishId);
    expect(photos.map((p) => p.isPrimary)).toEqual([true]);
  });
});

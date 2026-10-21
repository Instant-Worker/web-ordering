import path from "node:path";
import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const config = await import("@/server/stores/config");
const menu = await import("@/server/menu/service");
const duplicate = await import("@/server/stores/duplicate");
const { StoreCopyError, parseCopyGroups } = duplicate;

type Actor = { merchantId: string; membershipId: string | null };

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("copying one store to many, with undo, against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: Actor;
  let limited: Actor;
  let tebet: string;
  let bintaro: string;
  let rspi: string;
  let otherStore: string;
  let kopi: string;
  let croissant: string;
  let optionId: string;
  const all = () => true;
  const now = new Date("2026-10-17T03:00:00Z");
  const groups = parseCopyGroups(["hours", "prices"]);

  /** What a store holds in the copied tables, read straight from the database. */
  const rowsOf = async (storeId: string) => ({
    prices: await db
      .selectFrom("store_dish_prices")
      .select(["dish_id", "channel", "price", "is_available"])
      .where("store_id", "=", storeId)
      .orderBy("dish_id")
      .orderBy("channel")
      .execute(),
    options: await db.selectFrom("option_price_overrides").select(["option_id", "channel", "price_delta"]).where("store_id", "=", storeId).execute(),
    hours: await db.selectFrom("store_hours").select(["day_of_week", "open_time", "close_time"]).where("store_id", "=", storeId).orderBy("day_of_week").execute(),
    closures: await db.selectFrom("store_closures").select(["closed_on", "reason"]).where("store_id", "=", storeId).orderBy("closed_on").execute(),
  });

  /** Previews and copies as the Studio page does: one batch id, the preview's fingerprints. */
  const push = async (actor: Actor, targets: string[], keepTargetPrices = true, batchId = randomUUID()) => {
    const request = { sourceStoreId: tebet, targetStoreIds: targets, groups, keepTargetPrices };
    const previews = await duplicate.previewStoreCopies(db, actor, all, request, now);
    const fingerprints = Object.fromEntries(previews.flatMap((p) => (p.preview ? [[p.targetStoreId, p.preview.fingerprint]] : [])));
    const results = await duplicate.copyStoreToTargets(db, actor, all, { ...request, batchId, fingerprints }, now);
    return { previews, results, batchId, request, fingerprints };
  };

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
        { name: "Nostro Cafe", slug: "nostro" },
        { name: "Lain", slug: "lain" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    const input = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "", isActive: true });
    tebet = await config.createStore(db, owner, input("TBT", "Tebet"));
    bintaro = await config.createStore(db, owner, input("BTR", "Indy Bintaro"));
    rspi = await config.createStore(db, owner, input("RSPI", "RSPI Bintaro"));
    otherStore = await config.createStore(db, { merchantId: b.id, membershipId: null }, input("X", "Toko Lain"));

    const user = await db.insertInto("users").values({ email: "m@nostro.test", full_name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    // Manages Tebet and Bintaro, not RSPI.
    await db
      .insertInto("membership_stores")
      .values([
        { merchant_id: a.id, membership_id: membership.id, store_id: tebet },
        { merchant_id: a.id, membership_id: membership.id, store_id: bintaro },
      ])
      .execute();
    limited = { merchantId: a.id, membershipId: membership.id };

    const dish = (name: string, basePrice: number) =>
      menu.createDish(db, owner, { name, description: null, kind: "item", basePrice, sku: null, plu: null, isActive: true }, []);
    kopi = await dish("Ice Americano", 30000);
    croissant = await dish("Almond Croissant", 32000);
    const shot = await menu.createDish(db, owner, { name: "Extra shot", description: null, kind: "modifier", basePrice: 0, sku: null, plu: null, isActive: true }, []);
    const group = await db.insertInto("customization_groups").values({ merchant_id: a.id, parent_dish_id: kopi, name: "Tambahan" }).returning("id").executeTakeFirstOrThrow();
    optionId = (
      await db.insertInto("customization_options").values({ merchant_id: a.id, group_id: group.id, child_dish_id: shot, price_delta: 6000 }).returning("id").executeTakeFirstOrThrow()
    ).id;

    // Tebet, the source.
    await config.saveStoreHours(db, owner, tebet, [{ day: 1, open: "07:00", close: "22:00" }]);
    await config.addStoreClosure(db, owner, tebet, "2026-12-25", "Natal", null, "2026-10-17");
    await db
      .insertInto("store_dish_prices")
      .values([
        { store_id: tebet, dish_id: kopi, channel: "dine_in", price: 32000, is_available: true },
        { store_id: tebet, dish_id: croissant, channel: "dine_in", price: null, is_available: true },
      ])
      .execute();
    await db.insertInto("option_price_overrides").values({ option_id: optionId, store_id: tebet, channel: null, price_delta: 7000 }).execute();
    // Bintaro: its own Americano price and a croissant marked sold out; RSPI: its own croissant price and option price.
    await db
      .insertInto("store_dish_prices")
      .values([
        { store_id: bintaro, dish_id: kopi, channel: "dine_in", price: 30000, is_available: true },
        { store_id: bintaro, dish_id: croissant, channel: "dine_in", price: null, is_available: false },
        { store_id: rspi, dish_id: croissant, channel: "takeaway", price: 38000, is_available: true },
      ])
      .execute();
    await db.insertInto("option_price_overrides").values({ option_id: optionId, store_id: rspi, channel: null, price_delta: 5000 }).execute();
    await config.addStoreClosure(db, owner, rspi, "2026-11-10", "Renovasi", null, "2026-10-17");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("keeps each target's own prices by default, keeps its own Habis (Habis is not copied), and names what it kept", async () => {
    const beforeRspi = await rowsOf(rspi);
    const { previews, results } = await push(owner, [bintaro, rspi]);
    const bintaroPreview = previews.find((p) => p.targetStoreId === bintaro)!.preview!;
    // #552: the Habis Bintaro keeps is named too, not only the price.
    expect(bintaroPreview.kept).toEqual(["Ice Americano (makan di tempat) Rp30.000 dipertahankan", "Almond Croissant (makan di tempat) Habis dipertahankan"]);
    const prices = bintaroPreview.groups.find((g) => g.group === "prices")!;
    // Bintaro sells the croissant and has it Habis for dine-in: its own stock, kept (PM on #533), so the
    // preview does not list that row as a change at all.
    expect(prices.after.join("\n")).not.toMatch(/Almond Croissant \(makan di tempat\)/);
    expect(previews.find((p) => p.targetStoreId === rspi)!.preview!.kept).toEqual(["Almond Croissant (bawa pulang) Rp38.000 dipertahankan"]);
    expect(results.map((r) => r.status)).toEqual(["copied", "copied"]);

    const after = await rowsOf(bintaro);
    expect(after.prices.find((p) => p.dish_id === kopi)).toMatchObject({ price: "30000", is_available: true });
    expect(after.prices.find((p) => p.dish_id === croissant)).toMatchObject({ is_available: false });
    expect(after.options).toEqual([{ option_id: optionId, channel: null, price_delta: "7000" }]);
    expect(after.hours).toHaveLength(1);
    const rspiAfter = await rowsOf(rspi);
    expect(rspiAfter.prices.find((p) => p.dish_id === croissant && p.channel === "takeaway")).toMatchObject({ price: "38000" });
    expect(rspiAfter.options).toEqual([{ option_id: optionId, channel: null, price_delta: "5000" }]);
    // Its own closure stays, Tebet's is added.
    expect(rspiAfter.closures.map((c) => c.reason)).toEqual(["Renovasi", "Natal"]);

    // "Batalkan penyalinan" puts RSPI back exactly, checked in the database.
    const [history] = (await duplicate.listCopyHistory(db, owner)).filter((h) => h.targetStoreId === rspi);
    expect(history).toMatchObject({ source: "Tebet", target: "RSPI Bintaro", latest: true, undoneAt: null });
    await duplicate.undoStoreCopy(db, owner, all, history.id, now);
    expect(await rowsOf(rspi)).toEqual(beforeRspi);
    await expect(duplicate.undoStoreCopy(db, owner, all, history.id, now)).rejects.toThrow(/sudah dibatalkan/);
  });

  it("overwrites the target's prices when asked", async () => {
    await push(owner, [bintaro], false);
    const after = await rowsOf(bintaro);
    expect(after.prices.find((p) => p.dish_id === kopi)).toMatchObject({ price: "32000" });
  });

  it("undoes only the latest copy of a store, and only while nobody changed it since", async () => {
    const first = await push(owner, [rspi]);
    const second = await push(owner, [rspi], false);
    expect(first.results[0].copyId).toBeTruthy();
    await expect(duplicate.undoStoreCopy(db, owner, all, first.results[0].copyId!, now)).rejects.toThrow(/Hanya penyalinan terakhir/);
    // A price edited after the copy blocks the undo, so it never overwrites that edit.
    await db.updateTable("store_dish_prices").set({ price: 39000 }).where("store_id", "=", rspi).where("dish_id", "=", kopi).where("channel", "=", "dine_in").execute();
    await expect(duplicate.undoStoreCopy(db, owner, all, second.results[0].copyId!, now)).rejects.toThrow(/sudah diubah/);
  });

  it("does nothing more when the same batch is sent again", async () => {
    await db.deleteFrom("store_hours").where("store_id", "=", bintaro).execute();
    const run = await push(owner, [bintaro]);
    const count = async () => (await db.selectFrom("store_copies").select("id").where("batch_id", "=", run.batchId).execute()).length;
    expect(await count()).toBe(1);
    const again = await duplicate.copyStoreToTargets(db, owner, all, { ...run.request, batchId: run.batchId, fingerprints: run.fingerprints }, now);
    expect(again[0]).toMatchObject({ status: "copied", copyId: run.results[0].copyId });
    expect(await count()).toBe(1);
  });

  it("refuses a target the staff member does not manage, or of another merchant, and still copies the others", async () => {
    await db.deleteFrom("store_hours").where("store_id", "=", bintaro).execute();
    const { previews, results } = await push(limited, [bintaro, rspi, otherStore]);
    expect(previews.map((p) => p.error ?? "ok")).toEqual(["ok", "Toko tidak ditemukan.", "Toko tidak ditemukan."]);
    expect(results.map((r) => r.status)).toEqual(["copied", "failed", "failed"]);
    expect((await rowsOf(bintaro)).hours).toHaveLength(1);
    // History shows only stores this staff member manages.
    expect(new Set((await duplicate.listCopyHistory(db, limited)).map((h) => h.target))).toEqual(new Set(["Indy Bintaro"]));
    const rspiCopy = (await duplicate.listCopyHistory(db, owner)).find((h) => h.targetStoreId === rspi)!;
    await expect(duplicate.undoStoreCopy(db, limited, all, rspiCopy.id, now)).rejects.toThrow(StoreCopyError);
  });

  it("undoes a copy made before the store's midnight after it, closures of that day included (review 5565223719 of #211)", async () => {
    const input = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "Asia/Jakarta", isActive: true });
    const source = await config.createStore(db, owner, input("MLM1", "Malam Sumber"));
    const target = await config.createStore(db, owner, input("MLM2", "Malam Tujuan"));
    const copyAt = new Date("2026-10-17T16:50:00Z"); // 23:50 WIB, 17 Oct
    const undoAt = new Date("2026-10-17T17:10:00Z"); // 00:10 WIB, 18 Oct
    await config.addStoreClosure(db, owner, source, "2026-10-17", "Acara", null, "2026-10-17");
    const request = { sourceStoreId: source, targetStoreIds: [target], groups: parseCopyGroups(["hours"]), keepTargetPrices: true };
    const previews = await duplicate.previewStoreCopies(db, owner, all, request, copyAt);
    const fingerprints = Object.fromEntries(previews.flatMap((p) => (p.preview ? [[p.targetStoreId, p.preview.fingerprint]] : [])));
    const [result] = await duplicate.copyStoreToTargets(db, owner, all, { ...request, batchId: randomUUID(), fingerprints }, copyAt);
    expect(result).toMatchObject({ status: "copied", changed: ["hours"] });
    expect((await rowsOf(target)).closures.map((c) => c.reason)).toEqual(["Acara"]);

    // Past midnight the store's day is the 18th; the undo still compares and restores the 17th's rows.
    await duplicate.undoStoreCopy(db, owner, all, result.copyId!, undoAt);
    expect((await rowsOf(target)).closures).toEqual([]);
  });

  it("marks one copy as latest when two share a start time, the one undo accepts (review 5565223719 of #211)", async () => {
    // Two copies that each change RSPI: its hours are cleared before each.
    await db.deleteFrom("store_hours").where("store_id", "=", rspi).execute();
    const first = await push(owner, [rspi], false);
    await db.deleteFrom("store_hours").where("store_id", "=", rspi).execute();
    const second = await push(owner, [rspi], false);
    const ids = [first.results[0].copyId!, second.results[0].copyId!];
    expect(ids.every(Boolean)).toBe(true);
    // Two copies in one transaction tick have the same now(); later than every earlier copy of RSPI.
    await db.updateTable("store_copies").set({ created_at: new Date("2099-01-01T00:00:00Z") }).where("id", "in", ids).execute();
    const latest = (await duplicate.listCopyHistory(db, owner)).filter((h) => ids.includes(h.id) && h.latest);
    expect(latest).toHaveLength(1);
    const other = ids.find((id) => id !== latest[0].id)!;
    await expect(duplicate.undoStoreCopy(db, owner, all, other, now)).rejects.toThrow(/Hanya penyalinan terakhir/);
    await expect(duplicate.undoStoreCopy(db, owner, all, latest[0].id, now)).resolves.toBeTruthy();
  });

  it("refuses a missing batch, no target, or too many targets", async () => {
    const request = { sourceStoreId: tebet, targetStoreIds: [bintaro], groups, keepTargetPrices: true };
    await expect(duplicate.copyStoreToTargets(db, owner, all, { ...request, batchId: "x", fingerprints: {} }, now)).rejects.toThrow(StoreCopyError);
    await expect(duplicate.previewStoreCopies(db, owner, all, { ...request, targetStoreIds: [] }, now)).rejects.toThrow(/minimal satu/);
    const many = Array.from({ length: duplicate.TARGETS_PER_CALL + 1 }, () => randomUUID());
    await expect(duplicate.previewStoreCopies(db, owner, all, { ...request, targetStoreIds: many }, now)).rejects.toThrow(/Paling banyak/);
    // A target without a matching preview is refused, not copied blind.
    const [result] = await duplicate.copyStoreToTargets(db, owner, all, { ...request, batchId: randomUUID(), fingerprints: {} }, now);
    expect(result).toMatchObject({ status: "failed" });
  });
});

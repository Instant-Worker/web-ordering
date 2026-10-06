import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { orderingMessage } from "@/lib/ordering/availability";
import { GUEST_MESSAGE_MAX, normalizeGuestMessage } from "@/lib/stores/guest-message";

vi.mock("server-only", () => ({}));

const config = await import("@/server/stores/config");
const { listClosures } = await import("@/server/stores/closures");
const { storeOrderingState } = await import("@/server/stores/availability");
const { StoreAccessError } = await import("@/server/stores/access");

describe("guest message on a pause or closure", () => {
  it("trims, joins lines, treats blank as none, and refuses more than 80 characters", () => {
    expect(normalizeGuestMessage("  Dapur   sedang\n dibersihkan  ")).toEqual({ ok: true, value: "Dapur sedang dibersihkan" });
    expect(normalizeGuestMessage("   ")).toEqual({ ok: true, value: null });
    expect(normalizeGuestMessage(null)).toEqual({ ok: true, value: null });
    expect(normalizeGuestMessage("x".repeat(GUEST_MESSAGE_MAX))).toMatchObject({ ok: true });
    expect(normalizeGuestMessage("x".repeat(GUEST_MESSAGE_MAX + 1))).toMatchObject({ ok: false, error: expect.stringMatching(/80/) });
    // Counted in characters, as PostgreSQL does, so an emoji is one.
    expect(normalizeGuestMessage("☕".repeat(GUEST_MESSAGE_MAX))).toMatchObject({ ok: true });
    expect(normalizeGuestMessage("Tutup\u0007")).toMatchObject({ ok: false });
    // C1 controls and the Unicode line/paragraph separators are refused too, not turned into spaces.
    for (const bad of ["\u0080", "\u0085", "\u009f", " ", " "]) {
      expect(normalizeGuestMessage(`Tutup${bad}sebentar`)).toMatchObject({ ok: false, error: expect.stringMatching(/karakter/) });
    }
    // The characters right next to those ranges are ordinary text.
    expect(normalizeGuestMessage("Café buka")).toEqual({ ok: true, value: "Café buka" });
  });

  it("reaches guests only with the pause or closed day it belongs to", () => {
    expect(orderingMessage({ mode: "order", open: false, reason: "paused", message: "Kembali jam 3" })).toBe("Kembali jam 3");
    expect(orderingMessage({ mode: "order", open: false, reason: "closed_day", message: "Libur" })).toBe("Libur");
    expect(orderingMessage({ mode: "order", open: false, reason: "outside_hours", message: "Libur" })).toBeNull();
    expect(orderingMessage({ mode: "order", open: true, message: "Libur" })).toBeNull();
    expect(orderingMessage({ mode: "view_only", open: false, reason: "paused", message: "Libur" })).toBeNull();
    expect(orderingMessage({ mode: "order", open: false, reason: "paused" })).toBeNull();
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("pauses, closures and the closures list against PostgreSQL", () => {
  let db: Kysely<DB>;
  type Actor = { merchantId: string; membershipId: string | null };
  let owner: Actor;
  let limited: Actor;
  let other: Actor;
  let tebet: string;
  let bintaro: string;
  let otherStore: string;
  // 2026-09-28 is a Monday; Jakarta is UTC+7.
  const now = new Date("2026-09-28T10:00:00+07:00");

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
        { name: "Nostro Cafe", slug: "nostro-cafe" },
        { name: "Kopi Senja", slug: "kopi-senja" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const store = (code: string, name: string) => config.parseStoreInput({ code, name, address: "", phone: "", timezone: "", isActive: true });
    tebet = await config.createStore(db, owner, store("TBT", "Nostro Tebet"));
    bintaro = await config.createStore(db, owner, store("BTR", "Cafe Indy Bintaro"));
    otherStore = await config.createStore(db, other, store("A1", "Senja Tebet"));

    const user = await db.insertInto("users").values({ email: "manajer@nostro.test", full_name: "Manajer Bintaro" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: bintaro }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("saves a trimmed pause message, refuses a long one, and clears it on resume", async () => {
    const until = new Date("2026-09-28T12:00:00+07:00");
    await expect(config.setStorePause(db, owner, tebet, true, until, "x".repeat(81), now)).rejects.toThrow(/80 karakter/);
    expect((await config.getStoreSettings(db, owner.merchantId, tebet)).isPaused).toBe(false);

    await config.setStorePause(db, owner, tebet, true, until, "  Dapur sedang  dibersihkan ", now);
    expect(await config.getStoreSettings(db, owner.merchantId, tebet)).toMatchObject({ isPaused: true, pauseMessage: "Dapur sedang dibersihkan" });

    await config.setStorePause(db, owner, tebet, false, null, "ignored", now);
    expect(await config.getStoreSettings(db, owner.merchantId, tebet)).toMatchObject({ isPaused: false, pauseMessage: null });
  });

  it("keeps an over-long message out at the database too", async () => {
    await expect(
      db.updateTable("store_settings").set({ pause_message: "x".repeat(81) }).where("store_id", "=", tebet).execute(),
    ).rejects.toThrow(/store_settings_pause_message_length/);
    await expect(
      db.insertInto("store_closures").values({ store_id: tebet, closed_on: "2026-12-31" as unknown as Date, guest_message: "" }).execute(),
    ).rejects.toThrow(/store_closures_guest_message_length/);
  });

  it("gives guests the message only while the store is paused or closed that day", async () => {
    const until = new Date("2026-09-28T12:00:00+07:00");
    await config.setStorePause(db, owner, tebet, true, until, "Kembali jam 12", now);
    expect(await storeOrderingState(db, tebet, now)).toEqual({ mode: "order", open: false, reason: "paused", message: "Kembali jam 12" });
    // Once the pause has run out the note is not sent, even though nobody resumed.
    expect(await storeOrderingState(db, tebet, new Date("2026-09-28T12:00:01+07:00"))).toEqual({ mode: "order", open: true });
    await config.setStorePause(db, owner, tebet, false, null, null, now);

    await config.addStoreClosure(db, owner, tebet, "2026-09-28", "Pelatihan staf", "Libur pegawai, buka lagi besok", "2026-09-28");
    await config.addStoreClosure(db, owner, tebet, "2026-09-29", null, null, "2026-09-28");
    await expect(config.addStoreClosure(db, owner, tebet, "2026-09-30", null, "x".repeat(81), "2026-09-28")).rejects.toThrow(/80 karakter/);
    expect(await storeOrderingState(db, tebet, now)).toEqual({ mode: "order", open: false, reason: "closed_day", message: "Libur pegawai, buka lagi besok" });
    // The staff reason never reaches guests; a closure without a note sends none.
    expect(await storeOrderingState(db, tebet, new Date("2026-09-29T10:00:00+07:00"))).toEqual({ mode: "order", open: false, reason: "closed_day" });
    expect(await storeOrderingState(db, tebet, new Date("2026-09-30T10:00:00+07:00"))).toEqual({ mode: "order", open: true });
    expect(await config.getStoreClosures(db, tebet, "2026-09-28")).toEqual([
      { date: "2026-09-28", reason: "Pelatihan staf", guestMessage: "Libur pegawai, buka lagi besok" },
      { date: "2026-09-29", reason: null, guestMessage: null },
    ]);
  });

  it("lists pauses and closures from today on, for the stores the staff member manages", async () => {
    await config.setStorePause(db, owner, bintaro, true, null, "Sedang stok opname", now);
    await config.addStoreClosure(db, owner, bintaro, "2026-10-17", null, "Libur", "2026-09-28");
    await config.addStoreClosure(db, other, otherStore, "2026-09-28", null, "Tutup", "2026-09-28");
    await config.setStorePause(db, other, otherStore, true, null, "Merchant lain", now);
    // Yesterday's closure is history, not on the list.
    await db.insertInto("store_closures").values({ store_id: tebet, closed_on: "2026-09-27" as unknown as Date }).execute();

    const all = await listClosures(db, owner.merchantId, null, now);
    expect(all.map((e) => [e.kind, e.storeCode, e.kind === "closed" ? e.date : null, e.message])).toEqual([
      ["paused", "BTR", null, "Sedang stok opname"],
      ["closed", "TBT", "2026-09-28", "Libur pegawai, buka lagi besok"],
      ["closed", "TBT", "2026-09-29", null],
      ["closed", "BTR", "2026-10-17", "Libur"],
    ]);
    expect(all[1]).toMatchObject({ isToday: true, reason: "Pelatihan staf" });
    expect(all[0]).toMatchObject({ until: null });

    const limitedList = await listClosures(db, limited.merchantId, limited.membershipId, now);
    expect(limitedList.map((e) => e.storeCode)).toEqual(["BTR", "BTR"]);
    const otherList = await listClosures(db, other.merchantId, null, now);
    expect(otherList.map((e) => [e.kind, e.storeCode])).toEqual([
      ["paused", "A1"],
      ["closed", "A1"],
    ]);
  });

  it("refuses to reopen or remove a closure at a store the staff member does not manage", async () => {
    await expect(config.setStorePause(db, limited, tebet, false, null, null, now)).rejects.toThrow(StoreAccessError);
    await expect(config.removeStoreClosure(db, limited, tebet, "2026-09-29")).rejects.toThrow(StoreAccessError);
    await expect(config.setStorePause(db, other, bintaro, false, null, null, now)).rejects.toThrow(StoreAccessError);
    await expect(config.removeStoreClosure(db, other, tebet, "2026-09-29")).rejects.toThrow(StoreAccessError);
    expect((await listClosures(db, owner.merchantId, null, now)).length).toBe(4);

    // Within its own store the limited membership can do both.
    await config.setStorePause(db, limited, bintaro, false, null, null, now);
    await config.removeStoreClosure(db, limited, bintaro, "2026-10-17");
    expect(await listClosures(db, limited.merchantId, limited.membershipId, now)).toEqual([]);
  });
});

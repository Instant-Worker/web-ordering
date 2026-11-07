import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { nextTableCodes, orderModeUrl, tableOrderUrl, takeawayOrderUrl } from "@/server/stores/qr";

vi.mock("server-only", () => ({}));

type Entry = Awaited<ReturnType<typeof import("@/server/order/menu").resolveEntry>>;

const { QR_UNDO_MINUTES, StoreError, addTables, dineInQrNote, listStoreQr, modesWithQr, rotateTableQr, undoTableQrRotation } = await import("@/server/stores/tables");

describe("QR links", () => {
  it("point to the merchant's Servana Order page", () => {
    expect(tableOrderUrl("https://order.servana.id/", "kopi-senja", "abc_-1")).toBe(
      "https://order.servana.id/order/kopi-senja?t=abc_-1",
    );
    expect(takeawayOrderUrl("https://order.servana.id", "kopi-senja", "UTAMA")).toBe(
      "https://order.servana.id/order/kopi-senja?store=UTAMA&channel=takeaway",
    );
    expect(orderModeUrl("https://order.servana.id/", "nostro-cafe", "RSPI", "0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f")).toBe(
      "https://order.servana.id/order/nostro-cafe?store=RSPI&mode=0f6b2c1e-3d4a-4b5c-8d9e-0a1b2c3d4e5f",
    );
  });

  it("shows each order mode's QR when its own base channel is on, not only with takeaway (review of #210)", () => {
    const modes = [
      { id: "kamar", isEnabled: true, baseChannel: "dine_in" },
      { id: "kantor", isEnabled: true, baseChannel: "takeaway" },
      { id: "mati", isEnabled: false, baseChannel: "dine_in" },
    ];
    const ids = (store: { dineInEnabled: boolean; takeaway: boolean }) => modesWithQr(modes, store).map((m) => m.id);
    // Room service with takeaway off keeps its QR.
    expect(ids({ dineInEnabled: true, takeaway: false })).toEqual(["kamar"]);
    expect(ids({ dineInEnabled: false, takeaway: true })).toEqual(["kantor"]);
    expect(ids({ dineInEnabled: true, takeaway: true })).toEqual(["kamar", "kantor"]);
    expect(ids({ dineInEnabled: false, takeaway: false })).toEqual([]);
  });

  // Which sentence the Meja & QR tab shows instead of the table QR, from dine in's mode and who may order it
  // (review 5566965777): each one names only switches that really give the owner a table QR.
  it.each([
    [{ dineInMode: "table_qr", dineIn: true, dineInCashierOnly: false }, null],
    [{ dineInMode: "table_qr", dineIn: false, dineInCashierOnly: true }, "cashier_only"],
    [{ dineInMode: "counter", dineIn: false, dineInCashierOnly: false }, "counter"],
    [{ dineInMode: "counter", dineIn: false, dineInCashierOnly: true }, "counter_cashier_only"],
    // Dine in off: the query has no row, so no mode.
    [{ dineInMode: null, dineIn: false, dineInCashierOnly: false }, "off"],
  ] as const)("dine in %j shows the note %s", (qr, note) => {
    expect(dineInQrNote(qr)).toBe(note);
  });

  // A dine-in row saved with no mode is table QR here too, as in Studio (review of #392).
  it("offers table service on a dine-in row with no stored mode", async () => {
    const { tableServiceOptions } = await import("@/server/order/menu");
    const row = { payment_timing: "open_bill", dine_in_mode: null, call_waiter_enabled: true, request_bill_enabled: true };
    expect(tableServiceOptions(row, true)).toEqual({ callWaiter: true, callStaff: true, requestBill: true, openBill: true });
    expect(tableServiceOptions({ ...row, dine_in_mode: "counter" }, true)).toEqual({ callWaiter: false, callStaff: false, requestBill: false, openBill: false });
    expect(tableServiceOptions(undefined, true)).toEqual({ callWaiter: false, callStaff: false, requestBill: false, openBill: false });
    // «Panggil staf» needs both the call service and the Studio switch (ROB-01d).
    expect(tableServiceOptions(row, false)).toMatchObject({ callWaiter: true, callStaff: false });
    expect(tableServiceOptions({ ...row, call_waiter_enabled: false }, true)).toMatchObject({ callWaiter: false, callStaff: false });
  });

  it("numbers new tables after the highest number", () => {
    expect(nextTableCodes([], 3)).toEqual(["1", "2", "3"]);
    expect(nextTableCodes(["1", "2", "VIP", "10"], 2)).toEqual(["11", "12"]);
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("tables against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: { merchantId: string; membershipId: null };
  let other: { merchantId: string; membershipId: null };
  let storeId: string;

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
        { name: "A", slug: "a" },
        { name: "B", slug: "b" },
      ])
      .returning("id")
      .execute();
    actor = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const store = await db
      .insertInto("stores")
      .values({ merchant_id: a.id, code: "UTAMA", name: "Toko A" })
      .returning("id")
      .executeTakeFirstOrThrow();
    storeId = store.id;
    await db
      .insertInto("store_channels")
      .values([
        { store_id: storeId, channel: "dine_in", dine_in_mode: "table_qr" },
        { store_id: storeId, channel: "takeaway" },
      ])
      .execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("adds numbered tables with unguessable tokens", async () => {
    await addTables(db, actor, storeId, 3);
    await addTables(db, actor, storeId, 2);
    const [store] = await listStoreQr(db, actor.merchantId);
    expect(store).toMatchObject({ code: "UTAMA", dineIn: true, dineInEnabled: true, takeaway: true });
    expect(store.tables.map((t) => t.code)).toEqual(["1", "2", "3", "4", "5"]);
    expect(new Set(store.tables.map((t) => t.qrToken)).size).toBe(5);
    expect(store.tables[0].qrToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  // "Hanya di kasir" (store_channels.guest_ordering, PM decision on #355, review 5566771694): each guest way in
  // that `resolveEntry` opens by itself (table QR, takeaway link, order mode) is shut on a channel only the
  // cashier takes, so each of its `guest_ordering` filters is pinned on its own. A shut entry falls back to the
  // store link, which then offers no table, mode or takeaway.
  describe("a channel only the cashier takes", () => {
    let templateId: string;
    const modeIds: Record<string, string> = {};
    let qrToken: string;

    beforeAll(async () => {
      const template = await db
        .insertInto("form_templates")
        .values({ merchant_id: actor.merchantId, name: "Kamar", fields: JSON.stringify([{ id: "room", label: "Nomor kamar", labelEn: "Room number", type: "number", required: true }]) })
        .returning("id")
        .executeTakeFirstOrThrow();
      templateId = template.id;
      for (const base of ["dine_in", "takeaway"]) {
        const mode = await db
          .insertInto("store_order_modes")
          .values({ merchant_id: actor.merchantId, store_id: storeId, name: base === "dine_in" ? "Kamar" : "Antar", base_channel: base, form_template_id: templateId })
          .returning("id")
          .executeTakeFirstOrThrow();
        modeIds[base] = mode.id;
      }
      qrToken = (await listStoreQr(db, actor.merchantId))[0].tables[0].qrToken;
    });

    afterAll(async () => {
      await db.updateTable("store_channels").set({ guest_ordering: true }).where("store_id", "=", storeId).execute();
      await db.deleteFrom("store_order_modes").where("store_id", "=", storeId).execute();
      await db.deleteFrom("form_templates").where("id", "=", templateId).execute();
    });

    const guests = (channel: string, on: boolean) =>
      db.updateTable("store_channels").set({ guest_ordering: on }).where("store_id", "=", storeId).where("channel", "=", channel).execute();

    it.each([
      ["table QR", "dine_in", () => ({ kind: "table" as const, qrToken }), (got: Entry) => got?.table ?? null],
      ["takeaway link", "takeaway", () => ({ kind: "store" as const, storeCode: "UTAMA", channel: "takeaway" as const }), (got: Entry) => (got?.channels.includes("takeaway") ? got : null)],
      ["dine-in order mode", "dine_in", () => ({ kind: "mode" as const, storeCode: "UTAMA", modeId: modeIds.dine_in }), (got: Entry) => got?.mode ?? null],
      ["takeaway order mode", "takeaway", () => ({ kind: "mode" as const, storeCode: "UTAMA", modeId: modeIds.takeaway }), (got: Entry) => got?.mode ?? null],
    ])("the %s opens nothing while %s is only the cashier's", async (_name, channel, entry, opened) => {
      const { resolveEntry } = await import("@/server/order/menu");
      expect(opened(await resolveEntry(db, actor.merchantId, entry()))).not.toBeNull();
      await guests(channel, false);
      try {
        expect(opened(await resolveEntry(db, actor.merchantId, entry()))).toBeNull();
      } finally {
        await guests(channel, true);
      }
    });

    it("tells the Meja & QR tab that dine in is the cashier's, not off", async () => {
      await guests("dine_in", false);
      await guests("takeaway", false);
      try {
        expect((await listStoreQr(db, actor.merchantId))[0]).toMatchObject({ dineIn: false, dineInEnabled: false, takeaway: false, dineInCashierOnly: true, dineInMode: "table_qr" });
        // The mode is carried whoever may order, so the tab can name both switches (review 5566965777).
        await db.updateTable("store_channels").set({ dine_in_mode: "counter" }).where("store_id", "=", storeId).where("channel", "=", "dine_in").execute();
        const counter = (await listStoreQr(db, actor.merchantId))[0];
        expect(counter).toMatchObject({ dineInMode: "counter", dineInCashierOnly: true });
        expect(dineInQrNote(counter)).toBe("counter_cashier_only");
        await guests("dine_in", true);
        const counterGuests = (await listStoreQr(db, actor.merchantId))[0];
        expect(counterGuests).toMatchObject({ dineIn: false, dineInEnabled: true, dineInCashierOnly: false, dineInMode: "counter" });
        expect(dineInQrNote(counterGuests)).toBe("counter");
        // A NULL mode is table QR, as Studio reads it everywhere (review 5567058994).
        await db.updateTable("store_channels").set({ dine_in_mode: null }).where("store_id", "=", storeId).where("channel", "=", "dine_in").execute();
        expect((await listStoreQr(db, actor.merchantId))[0]).toMatchObject({ dineIn: true, dineInMode: "table_qr" });
        await guests("dine_in", false);
        const legacy = (await listStoreQr(db, actor.merchantId))[0];
        expect(legacy).toMatchObject({ dineInMode: "table_qr", dineInCashierOnly: true });
        expect(dineInQrNote(legacy)).toBe("cashier_only");
      } finally {
        await db.updateTable("store_channels").set({ dine_in_mode: "table_qr" }).where("store_id", "=", storeId).where("channel", "=", "dine_in").execute();
        await guests("dine_in", true);
        await guests("takeaway", true);
      }
      expect((await listStoreQr(db, actor.merchantId))[0]).toMatchObject({ dineIn: true, dineInCashierOnly: false });
    });
  });

  it("counts a dine-in row with no stored mode as table QR on the store list (review of #392)", async () => {
    const { storeFacts } = await import("@/server/stores/overview");
    const mode = (value: string | null) => db.updateTable("store_channels").set({ dine_in_mode: value }).where("store_id", "=", storeId).where("channel", "=", "dine_in").execute();
    try {
      await mode(null);
      expect((await storeFacts(db, actor.merchantId, [storeId])).get(storeId)?.tableQr).toBe(true);
      await mode("counter");
      expect((await storeFacts(db, actor.merchantId, [storeId])).get(storeId)?.tableQr).toBe(false);
    } finally {
      await mode("table_qr");
    }
  });

  it("rotates one table's token", async () => {
    const [before] = await listStoreQr(db, actor.merchantId);
    await rotateTableQr(db, actor, before.tables[0].id);
    const [after] = await listStoreQr(db, actor.merchantId);
    expect(after.tables[0].qrToken).not.toBe(before.tables[0].qrToken);
    expect(after.tables[1].qrToken).toBe(before.tables[1].qrToken);
  });

  it("puts the printed QR back on Batalkan, once, and only within the undo window", async () => {
    const [before] = await listStoreQr(db, actor.merchantId);
    const table = before.tables[2];
    const t0 = new Date();
    await rotateTableQr(db, actor, table.id);
    const opens = async (token: string) =>
      Boolean(await db.selectFrom("dining_tables").select("id").where("qr_token", "=", token).where("is_active", "=", true).executeTakeFirst());
    // The old QR stops at once; the kept token never opens the table.
    expect(await opens(table.qrToken)).toBe(false);
    await expect(undoTableQrRotation(db, other, table.id, t0)).rejects.toThrow(StoreError);
    await undoTableQrRotation(db, actor, table.id, t0);
    expect(await opens(table.qrToken)).toBe(true);
    const restored = await db.selectFrom("dining_tables").select(["qr_token", "previous_qr_token"]).where("id", "=", table.id).executeTakeFirstOrThrow();
    expect(restored).toEqual({ qr_token: table.qrToken, previous_qr_token: null });
    await expect(undoTableQrRotation(db, actor, table.id, t0)).rejects.toThrow(/tidak bisa dipakai lagi/);

    await rotateTableQr(db, actor, table.id);
    const late = new Date(Date.now() + (QR_UNDO_MINUTES + 1) * 60_000);
    await expect(undoTableQrRotation(db, actor, table.id, late)).rejects.toThrow(/tidak bisa dipakai lagi/);
    expect(await opens(table.qrToken)).toBe(false);
  });

  it("refuses staff limited to another store", async () => {
    const second = await db.insertInto("stores").values({ merchant_id: actor.merchantId, code: "DUA", name: "Toko Dua" }).returning("id").executeTakeFirstOrThrow();
    const user = await db.insertInto("users").values({ email: "kasir@a.test", full_name: "K" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: actor.merchantId, name: "Manajer" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: actor.merchantId, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: actor.merchantId, membership_id: membership.id, store_id: second.id }).execute();
    const limited = { merchantId: actor.merchantId, membershipId: membership.id };
    const [store] = await listStoreQr(db, actor.merchantId, null, storeId);
    await expect(rotateTableQr(db, limited, store.tables[0].id)).rejects.toThrow(StoreError);
    await expect(undoTableQrRotation(db, limited, store.tables[0].id)).rejects.toThrow(StoreError);
    expect(await listStoreQr(db, actor.merchantId, membership.id, storeId)).toEqual([]);
  });

  it("refuses bad counts and another merchant's store or table", async () => {
    await expect(addTables(db, actor, storeId, 0)).rejects.toThrow(StoreError);
    await expect(addTables(db, actor, storeId, 101)).rejects.toThrow(StoreError);
    await expect(addTables(db, other, storeId, 1)).rejects.toThrow(StoreError);
    const [store] = await listStoreQr(db, actor.merchantId);
    await expect(rotateTableQr(db, other, store.tables[0].id)).rejects.toThrow(StoreError);
    expect(await listStoreQr(db, other.merchantId)).toEqual([]);
  });
});

describe("QR base address", () => {
  it("uses ORDER_BASE_URL, and the request address only outside production", async () => {
    const { resolveOrderBaseUrl } = await import("@/server/stores/qr");
    expect(resolveOrderBaseUrl({ ORDER_BASE_URL: "https://order.servana.id", NODE_ENV: "production" }, "http://x")).toBe(
      "https://order.servana.id",
    );
    expect(resolveOrderBaseUrl({ NODE_ENV: "production" }, "http://internal:3000")).toBeNull();
    expect(resolveOrderBaseUrl({ ORDER_BASE_URL: "javascript:alert(1)", NODE_ENV: "production" }, "http://x")).toBeNull();
    expect(resolveOrderBaseUrl({ NODE_ENV: "development" }, "http://localhost:3100")).toBe("http://localhost:3100");
  });
});

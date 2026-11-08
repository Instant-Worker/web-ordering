import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { migrate } from "@/server/db/migrations";
import { advanceTicket, loadBoard, loadThresholds, saveThresholds } from "@/server/kds/board";
import { authenticateScreen, createScreen, listScreens, pairScreen } from "@/server/kds/screens";
import { repairDevice, setDeviceEnabled } from "@/server/stores/devices";

vi.mock("server-only", () => ({}));

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("KDS against PostgreSQL (migration 0162)", () => {
  let raw: Client;
  let db: Kysely<DB>;
  const ids = { a: "", storeA: "", b: "", storeB: "", member: "", dish: "" };
  const perms = new Set(["order.kitchen"]);

  const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await raw.query<T>(sql, params)).rows[0];
  const order = async (no: string, awaitsPayment = false, release: "none" | "future" = "none") => {
    const releaseAt = release === "future" ? new Date(Date.now() + 3_600_000) : null;
    const o = await one<{ id: string }>(
      `INSERT INTO orders (merchant_id, store_id, source, channel, business_date, order_no, subtotal, grand_total, status, payment_status, kitchen_awaits_payment, kitchen_release_at, scheduled_at)
       VALUES ($1, $2, 'qr_table', 'takeaway', '2026-11-08', $3, 1000, 1000, 'placed', 'paid', $4, $5, $6) RETURNING id`,
      [ids.a, ids.storeA, no, awaitsPayment, releaseAt, releaseAt],
    );
    const item = await one<{ id: string }>(
      "INSERT INTO order_items (order_id, depth, dish_id, name_snapshot, unit_price, qty, line_total) VALUES ($1, 0, $2, 'Kopi', 1000, 1, 1000) RETURNING id",
      [o.id, ids.dish],
    );
    return { orderId: o.id, itemId: item.id };
  };
  const status = async (itemId: string) => (await one<{ kitchen_status: string }>("SELECT kitchen_status FROM order_items WHERE id = $1", [itemId])).kitchen_status;

  beforeAll(async () => {
    raw = new Client({ connectionString: url });
    await raw.connect();
    await raw.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(raw, path.join(process.cwd(), "db/migrations"));
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: url }) }) });
    ids.a = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('A', 'a') RETURNING id")).id;
    ids.b = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('B', 'b') RETURNING id")).id;
    ids.storeA = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S1', 'A1') RETURNING id", [ids.a])).id;
    ids.storeB = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S1', 'B1') RETURNING id", [ids.b])).id;
    const user = await one<{ id: string }>("INSERT INTO users (email, full_name) VALUES ('d@a.test', 'Dapur') RETURNING id");
    const role = await one<{ id: string }>("INSERT INTO roles (merchant_id, name) VALUES ($1, 'Dapur') RETURNING id", [ids.a]);
    ids.member = (await one<{ id: string }>("INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES ($1, $2, $3, 'active') RETURNING id", [user.id, ids.a, role.id])).id;
    ids.dish = (await one<{ id: string }>("INSERT INTO dishes (merchant_id, name, base_price) VALUES ($1, 'Kopi', 1000) RETURNING id", [ids.a])).id;
  });

  afterAll(async () => {
    await db?.destroy();
    await raw?.end();
  });

  it("advances a ticket one step per tap and ignores a tap when nothing is left", async () => {
    const { orderId, itemId } = await order("K-1");
    const move = () => advanceTicket(db, { merchantId: ids.a, storeId: ids.storeA, orderId, membershipId: ids.member, permissions: perms });
    expect(await move()).toEqual({ moved: true, to: "preparing" });
    expect(await move()).toEqual({ moved: true, to: "ready" });
    expect(await status(itemId)).toBe("ready");
    expect(await move()).toEqual({ moved: true, to: "served" });
    expect(await move()).toEqual({ moved: false });
  });

  it("does not touch another merchant's or another store's order", async () => {
    const { orderId, itemId } = await order("K-2");
    expect(await advanceTicket(db, { merchantId: ids.b, storeId: ids.storeB, orderId, membershipId: ids.member, permissions: perms })).toEqual({ moved: false });
    expect(await status(itemId)).toBe("queued");
    expect((await loadBoard(db, ids.b, ids.storeB)).tickets).toEqual([]);
  });

  it("keeps an order that still waits for payment off the board", async () => {
    const { orderId } = await order("K-3", true);
    const { tickets } = await loadBoard(db, ids.a, ids.storeA);
    expect(tickets.some((t) => t.orderId === orderId)).toBe(false);
    expect(await advanceTicket(db, { merchantId: ids.a, storeId: ids.storeA, orderId, membershipId: ids.member, permissions: perms })).toEqual({ moved: false });
  });

  it("stores the limits per store and refuses a bad pair", async () => {
    expect(await loadThresholds(db, ids.a, ids.storeA)).toEqual({ warnMin: 8, lateMin: 15 });
    expect(await saveThresholds(db, ids.a, ids.storeA, { warnMin: 5, lateMin: 10 })).toBeNull();
    expect(await loadThresholds(db, ids.a, ids.storeA)).toEqual({ warnMin: 5, lateMin: 10 });
    expect(await loadThresholds(db, ids.b, ids.storeB)).toEqual({ warnMin: 8, lateMin: 15 });
    expect(await saveThresholds(db, ids.a, ids.storeA, { warnMin: 10, lateMin: 5 })).toMatch(/lebih besar/);
    expect(await saveThresholds(db, ids.b, ids.storeA, { warnMin: 5, lateMin: 10 })).toBe("Cabang tidak ditemukan.");
  });

  it("refuses to move a scheduled order before it is released to the kitchen", async () => {
    const { orderId, itemId } = await order("K-4", false, "future");
    expect(await advanceTicket(db, { merchantId: ids.a, storeId: ids.storeA, orderId, membershipId: ids.member, permissions: perms })).toEqual({ moved: false });
    expect(await status(itemId)).toBe("queued");
  });

  it("moves a ticket for a screen with no staff member and records the screen in the history", async () => {
    const { orderId, itemId } = await order("K-5");
    const screen = await createScreen(db, { merchantId: ids.a, membershipId: ids.member }, { storeId: ids.storeA, name: "Dapur utama" });
    const { screen: paired } = await pairScreen(db, screen.pairingCode);
    const result = await advanceTicket(db, { merchantId: ids.a, storeId: ids.storeA, orderId, membershipId: null, screenId: paired.id, permissions: perms });
    expect(result).toEqual({ moved: true, to: "preparing" });
    expect(await status(itemId)).toBe("preparing");
    const history = await one<{ actor_type: string; actor_id: string }>("SELECT actor_type, actor_id FROM order_status_history WHERE order_id = $1 ORDER BY id DESC LIMIT 1", [orderId]);
    expect(history).toEqual({ actor_type: "system", actor_id: `kds:${paired.id}` });
  });

  describe("kitchen screens", () => {
    it("pairs once with a code, then the token opens only its own store", async () => {
      const made = await createScreen(db, { merchantId: ids.a, membershipId: ids.member }, { storeId: ids.storeA, name: "Pass" });
      expect(made.code).toMatch(/^DAPUR-\d+$/);
      const { token, screen } = await pairScreen(db, made.pairingCode.toLowerCase());
      expect(screen.storeId).toBe(ids.storeA);
      await expect(pairScreen(db, made.pairingCode)).rejects.toThrow(/Kode salah/);
      expect((await authenticateScreen(db, token))?.id).toBe(screen.id);
      expect(await authenticateScreen(db, undefined)).toBeNull();
      expect(await authenticateScreen(db, "not-a-token")).toBeNull();
    });

    it("refuses a code that has expired", async () => {
      const made = await createScreen(db, { merchantId: ids.a, membershipId: ids.member }, { storeId: ids.storeA, name: "Lama" }, new Date(Date.now() - 2 * 86_400_000));
      await expect(pairScreen(db, made.pairingCode)).rejects.toThrow(/Kode salah/);
    });

    it("does not let one merchant add a screen to another merchant's store", async () => {
      await expect(createScreen(db, { merchantId: ids.b, membershipId: null }, { storeId: ids.storeA, name: "X" })).rejects.toThrow(/tidak ditemukan/);
    });

    it("stops the token at once when the screen is disabled or paired again, and takes it back when enabled", async () => {
      const actor = { merchantId: ids.a, membershipId: ids.member };
      const made = await createScreen(db, actor, { storeId: ids.storeA, name: "Cabut" });
      const { token } = await pairScreen(db, made.pairingCode);
      await setDeviceEnabled(db, actor, made.screenId, false);
      expect(await authenticateScreen(db, token)).toBeNull();
      await setDeviceEnabled(db, actor, made.screenId, true);
      expect(await authenticateScreen(db, token)).not.toBeNull();
      const again = await repairDevice(db, actor, made.screenId);
      expect(await authenticateScreen(db, token)).toBeNull();
      const second = await pairScreen(db, again.pairingCode);
      expect(second.token).not.toBe(token);
      expect(await authenticateScreen(db, second.token)).not.toBeNull();
    });

    it("lists the waiting pairing code only while it is valid and numbers the screens", async () => {
      const rows = await listScreens(db, ids.a, ids.storeA);
      expect(rows.length).toBeGreaterThan(2);
      expect(new Set(rows.map((row) => row.code)).size).toBe(rows.length);
      expect(rows.filter((row) => row.status === "active").every((row) => row.pairingCode === null)).toBe(true);
      expect(await listScreens(db, ids.b, ids.storeA)).toEqual([]);
    });
  });
});

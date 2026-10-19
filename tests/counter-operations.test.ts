import { randomUUID } from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const day = "2026-09-26";

describe.skipIf(!testDatabaseUrl)("Servana Counter operations against PostgreSQL (migration 0004)", () => {
  let db: Client;
  const ids = {
    merchant: "", store: "", cashier: "", device: "", dish: "", drink: "", cash: "", qris: "", gateway: "", shift: "",
  };

  const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await db.query<T>(sql, params)).rows[0];

  const insertOrder = (values: { id?: string; orderNo: string; source?: string; total: number; synced?: boolean }) =>
    one<{ id: string }>(
      `INSERT INTO orders (id, merchant_id, store_id, source, device_id, channel, business_date, order_no,
                           subtotal, grand_total, status, payment_status, created_by, shift_id, guest_count,
                           device_created_at, synced_at)
       VALUES ($1, $2, $3, $4, $5, 'dine_in', $6, $7, $8, $8, 'placed', 'paid', $9, $10, 2, $11, $12)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [
        values.id ?? randomUUID(), ids.merchant, ids.store, values.source ?? "console",
        values.source === "qr_table" ? null : ids.device, day, values.orderNo, values.total,
        values.source === "qr_table" ? null : ids.cashier, values.source === "qr_table" ? null : ids.shift,
        values.synced ? "2026-09-26T10:00:00+07" : null, values.synced ? "2026-09-26T12:00:00+07" : null,
      ],
    );

  const insertItem = (orderId: string, dishId: string, lineTotal: number, parent?: { id: string; optionId: string }) =>
    one<{ id: string; kitchen_status: string | null }>(
      `INSERT INTO order_items (order_id, parent_order_item_id, customization_option_id, depth, dish_id,
                                name_snapshot, unit_price, qty, line_total)
       VALUES ($1, $2, $3, $4, $5, 'x', $6, 1, $6) RETURNING id, kitchen_status`,
      [orderId, parent?.id ?? null, parent?.optionId ?? null, parent ? 1 : 0, dishId, lineTotal],
    );

  const insertPayment = (orderId: string, method: string, amount: number, extra: { offline?: boolean; gateway?: boolean } = {}) =>
    one<{ id: string }>(
      `INSERT INTO payments (order_id, merchant_payment_method_id, amount, status, idempotency_key, device_id,
                             shift_id, received_by, integration_id, device_created_at, paid_at)
       VALUES ($1, $2, $3, 'paid', $4, $5, $6, $7, $8, $9, now()) RETURNING id`,
      [
        orderId, method, amount, randomUUID(), ids.device, ids.shift, ids.cashier,
        extra.gateway ? ids.gateway : null, extra.offline ? "2026-09-26T10:00:00+07" : null,
      ],
    );

  beforeAll(async () => {
    db = new Client({ connectionString: testDatabaseUrl });
    await db.connect();
    await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(db, path.join(process.cwd(), "db/migrations"));

    ids.merchant = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('Cafe A', 'cafe-a') RETURNING id")).id;
    await db.query("INSERT INTO merchant_settings (merchant_id) VALUES ($1)", [ids.merchant]);
    ids.store = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'S1', 'Pusat') RETURNING id", [ids.merchant])).id;
    const user = await one<{ id: string }>("INSERT INTO users (email, full_name) VALUES ('kasir@a.test', 'Rina') RETURNING id");
    const role = await one<{ id: string }>("INSERT INTO roles (merchant_id, name) VALUES ($1, 'Kasir') RETURNING id", [ids.merchant]);
    ids.cashier = (await one<{ id: string }>(
      "INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES ($1, $2, $3, 'active') RETURNING id",
      [user.id, ids.merchant, role.id],
    )).id;
    ids.device = (await one<{ id: string }>(
      "INSERT INTO ordering_devices (store_id, type, code, name, status) VALUES ($1, 'console', 'POS-01', 'Kasir 1', 'active') RETURNING id",
      [ids.store],
    )).id;
    ids.dish = (await one<{ id: string }>("INSERT INTO dishes (merchant_id, name, base_price, track_stock) VALUES ($1, 'Nasi Goreng', 30000, true) RETURNING id", [ids.merchant])).id;
    ids.drink = (await one<{ id: string }>("INSERT INTO dishes (merchant_id, name, base_price) VALUES ($1, 'Es Teh', 8000) RETURNING id", [ids.merchant])).id;
    ids.gateway = (await one<{ id: string }>("INSERT INTO integrations (merchant_id, provider_code) VALUES ($1, 'midtrans') RETURNING id", [ids.merchant])).id;
    ids.cash = (await one<{ id: string }>("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) VALUES ($1, 'cash_at_counter') RETURNING id", [ids.merchant])).id;
    ids.qris = (await one<{ id: string }>("INSERT INTO merchant_payment_methods (merchant_id, payment_method_code, integration_id) VALUES ($1, 'qris', $2) RETURNING id", [ids.merchant, ids.gateway])).id;
    ids.shift = (await one<{ id: string }>(
      "INSERT INTO cashier_shifts (store_id, device_id, opened_by, opening_cash, business_date) VALUES ($1, $2, $3, 100000, $4) RETURNING id",
      [ids.store, ids.device, ids.cashier, day],
    )).id;
  });

  afterAll(async () => {
    await db?.end();
  });

  describe("offline sync", () => {
    it("replays an order and a stock movement without duplicating them", async () => {
      const orderId = randomUUID();
      expect(await insertOrder({ id: orderId, orderNo: "POS-01-0001", total: 30000, synced: true })).toEqual({ id: orderId });
      expect(await insertOrder({ id: orderId, orderNo: "POS-01-0001", total: 30000, synced: true })).toBeUndefined();

      const movement = [randomUUID(), ids.store, ids.drink, ids.device];
      const replayStock = () =>
        db.query(
          `INSERT INTO stock_movements (id, store_id, dish_id, type, qty, device_id, device_created_at, synced_at)
           VALUES ($1, $2, $3, 'stock_in', 24, $4, now(), now()) ON CONFLICT (id) DO NOTHING`,
          movement,
        );
      await replayStock();
      await replayStock();
      const stock = await one<{ qty_on_hand: string }>("SELECT qty_on_hand FROM store_stock WHERE dish_id = $1", [ids.drink]);
      expect(Number(stock.qty_on_hand)).toBe(24);
    });

    it("accepts an offline cash payment and refuses an offline gateway payment", async () => {
      const order = await insertOrder({ orderNo: "POS-01-0002", total: 8000, synced: true });
      await expect(insertPayment(order.id, ids.cash, 8000, { offline: true })).resolves.toBeDefined();
      await expect(insertPayment(order.id, ids.qris, 8000, { offline: true, gateway: true })).rejects.toThrow(
        "payments_offline_without_gateway",
      );
    });

    it("keeps a rejected row with its payload", async () => {
      const run = await one<{ id: string }>(
        "INSERT INTO device_sync_runs (device_id, direction, records_received, records_rejected, status) VALUES ($1, 'push', 3, 1, 'partial') RETURNING id",
        [ids.device],
      );
      await db.query(
        "INSERT INTO device_sync_rejects (run_id, table_name, record_id, reason, payload) VALUES ($1, 'orders', $2, 'dish deleted', '{}')",
        [run.id, randomUUID()],
      );
      const open = await one<{ count: string }>("SELECT count(*) FROM device_sync_rejects WHERE resolved_at IS NULL");
      expect(Number(open.count)).toBe(1);
    });
  });

  describe("kitchen status", () => {
    it("starts top-level items as queued and leaves customizations empty", async () => {
      const order = await insertOrder({ orderNo: "K-1", total: 30000 });
      const group = await one<{ id: string }>("INSERT INTO customization_groups (merchant_id, parent_dish_id, name) VALUES ($1, $2, 'Minum') RETURNING id",
        [ids.merchant, ids.dish],);
      const option = await one<{ id: string }>(
        "INSERT INTO customization_options (merchant_id, group_id, child_dish_id) VALUES ($1, $2, $3) RETURNING id",
        [ids.merchant, group.id, ids.drink],
      );
      const item = await insertItem(order.id, ids.dish, 30000);
      const child = await insertItem(order.id, ids.drink, 0, { id: item.id, optionId: option.id });
      expect(item.kitchen_status).toBe("queued");
      expect(child.kitchen_status).toBeNull();
    });

    it("stamps skipped steps, refuses going back, and cancels a voided item", async () => {
      const order = await insertOrder({ orderNo: "K-2", total: 60000 });
      const item = await insertItem(order.id, ids.dish, 30000);
      const ready = await one<{ preparing_at: Date | null; ready_at: Date | null }>(
        "UPDATE order_items SET kitchen_status = 'ready' WHERE id = $1 RETURNING preparing_at, ready_at",
        [item.id],
      );
      expect(ready.preparing_at).not.toBeNull();
      expect(ready.ready_at).not.toBeNull();
      await expect(db.query("UPDATE order_items SET kitchen_status = 'preparing' WHERE id = $1", [item.id])).rejects.toThrow(
        "cannot go back",
      );

      const other = await insertItem(order.id, ids.dish, 30000);
      const voided = await one<{ kitchen_status: string }>(
        "UPDATE order_items SET voided_at = now(), voided_by = $2, void_reason = 'salah input' WHERE id = $1 RETURNING kitchen_status",
        [other.id, ids.cashier],
      );
      expect(voided.kitchen_status).toBe("cancelled");
    });
  });

  describe("daily close", () => {
    it("snapshots the day, cannot be edited, and a late order makes a new version", async () => {
      await db.query("DELETE FROM order_items; DELETE FROM payments; DELETE FROM orders;");

      const counter = await insertOrder({ orderNo: "POS-01-0101", total: 38000 });
      const nasi = await insertItem(counter.id, ids.dish, 30000);
      await insertItem(counter.id, ids.drink, 8000);
      const voided = await insertItem(counter.id, ids.dish, 30000);
      await db.query("UPDATE order_items SET voided_at = now(), voided_by = $2 WHERE id = $1", [voided.id, ids.cashier]);
      await insertPayment(counter.id, ids.cash, 38000);

      const qr = await insertOrder({ orderNo: "W-0001", source: "qr_table", total: 30000 });
      await insertItem(qr.id, ids.dish, 30000);
      // A discount, a charge and rounding on the guest order, so the day's breakdown has every line (#451):
      // 30.000 - 3.000 + 3.300 - 300 = 30.000.
      await db.query("UPDATE orders SET discount_total = 3000, charge_total = 3300, rounding_amount = -300 WHERE id = $1", [qr.id]);
      const qrPayment = await insertPayment(qr.id, ids.qris, 30000, { gateway: true });
      await db.query("INSERT INTO refunds (payment_id, order_id, amount, reason, status) VALUES ($1, $2, 5000, 'kurang', 'succeeded')", [
        qrPayment.id,
        qr.id,
      ]);

      await db.query("UPDATE cashier_shifts SET status = 'closed', expected_cash = 138000, counted_cash = 137000 WHERE id = $1", [ids.shift]);

      const first = await one<{ id: string }>("SELECT close_business_day($1, $2, $3, 'console', $4) AS id", [
        ids.store, day, ids.cashier, ids.device,
      ]);
      const closing = await one<Record<string, string | number>>("SELECT * FROM daily_closings WHERE id = $1", [first.id]);
      expect(closing).toMatchObject({
        version: 1, order_count: 2, guest_count: 4, void_item_count: 1, refund_count: 1, shift_count: 1, open_shift_count: 0,
      });
      expect(Number(closing.net_sales)).toBe(68000);
      // Day close shows kotor, diskon, pajak & biaya and pembulatan above bersih, and they add up (#451).
      const figures = ["gross_sales", "discount_total", "charge_total", "rounding_total"].map((key) => Number(closing[key]));
      expect(figures).toEqual([68000, 3000, 3300, -300]);
      const [gross, discount, charge, rounding] = figures;
      expect(gross - discount + charge + rounding).toBe(Number(closing.net_sales));
      expect(Number(closing.paid_total)).toBe(68000);
      expect(Number(closing.void_amount)).toBe(30000);
      expect(Number(closing.refund_total)).toBe(5000);
      expect(Number(closing.cash_difference)).toBe(-1000);

      const payments = await db.query("SELECT payment_method_code, amount, refund_amount FROM daily_closing_payments WHERE closing_id = $1 ORDER BY 1", [first.id]);
      expect(payments.rows.map((row) => [row.payment_method_code, Number(row.amount), Number(row.refund_amount)])).toEqual([
        ["cash_at_counter", 38000, 0],
        ["qris", 30000, 5000],
      ]);
      const cashier = await one<{ order_count: number; payment_total: string }>(
        "SELECT order_count, payment_total FROM daily_closing_cashiers WHERE closing_id = $1",
        [first.id],
      );
      expect([cashier.order_count, Number(cashier.payment_total)]).toEqual([1, 68000]);
      const nasiSales = await one<{ qty: number; amount: string }>(
        "SELECT qty, amount FROM daily_closing_dishes WHERE closing_id = $1 AND dish_id = $2",
        [first.id, ids.dish],
      );
      expect([nasiSales.qty, Number(nasiSales.amount)]).toEqual([2, 60000]);
      expect(nasi.kitchen_status).toBe("queued");

      await expect(db.query("UPDATE daily_closings SET note = 'x' WHERE id = $1", [first.id])).rejects.toThrow("closed report");
      await expect(db.query("DELETE FROM daily_closing_payments WHERE closing_id = $1", [first.id])).rejects.toThrow("closed report");

      // An order made offline that morning syncs after the close.
      await insertOrder({ orderNo: "POS-01-0102", total: 8000, synced: true });
      const second = await one<{ id: string }>("SELECT close_business_day($1, $2, $3, 'web_admin') AS id", [ids.store, day, ids.cashier]);
      const latest = await one<{ id: string; version: number; supersedes_id: string; order_count: number }>(
        "SELECT id, version, supersedes_id, order_count FROM latest_daily_closings WHERE store_id = $1 AND business_date = $2",
        [ids.store, day],
      );
      expect(latest).toEqual({ id: second.id, version: 2, supersedes_id: first.id, order_count: 3 });
    });
  });
});

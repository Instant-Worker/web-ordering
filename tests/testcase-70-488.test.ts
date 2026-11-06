import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { getGuestOrder } = await import("@/server/order/place");

/*
 * Kasus uji Issue #488 (#70), ditulis sebelum kodenya: QRIS kasir yang dibayar untuk tagihan meja
 * setelah tagihannya ditutup atau kodenya kedaluwarsa dicatat `flagRefund` dengan `order_id: null`
 * dan `table_session_id` terisi (src/server/counter/qris.ts), sedangkan `getGuestOrder` menjumlah
 * refund lewat `refunds.order_id` saja. Tamu yang membuka halaman pesanannya tidak melihat
 * "Pengembalian dana sedang kami proses" sampai staf mengembalikan uangnya (ADR-034, #480).
 *
 * Putusan yang dipakai di sini: refund tingkat tagihan tampil pada SETIAP pesanan yang masih hidup di
 * tagihan itu (satu-satunya halaman yang dipantau tamu), tidak pada pesanan meja lain.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const DAY = "2026-09-26";
const NOON = new Date(`${DAY}T12:00:00+07:00`);
const TABLE_1 = "dev-table-1";
const TABLE_2 = "dev-table-2";

describe.skipIf(!testDatabaseUrl)("refund tagihan meja tampil di halaman pesanan tamu (#488)", () => {
  let db: Kysely<DB>;
  let method = "";
  let orderNo = 0;

  const tableId = async (qrToken: string) =>
    (await db.selectFrom("dining_tables").select("id").where("qr_token", "=", qrToken).executeTakeFirstOrThrow()).id;

  /** An open bill on a table, as a guest's QR round opens it. */
  const openBill = async (qrToken: string) => {
    const row = await db
      .insertInto("table_sessions")
      .values({ store_id: STORE, table_id: await tableId(qrToken), status: "open", opened_via: "qr" })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  };

  /** A round on that bill: a guest order paid on the bill, the way the QR page places it. */
  const round = async (sessionId: string, total = 50_000) =>
    (
      await db
        .insertInto("orders")
        .values({
          merchant_id: MERCHANT,
          store_id: STORE,
          source: "qr_table",
          channel: "dine_in",
          table_session_id: sessionId,
          business_date: DAY,
          rounding_mode: "none",
          order_no: `T-${++orderNo}`,
          status: "placed",
          payment_status: "on_bill",
          subtotal: total,
          grand_total: total,
          placed_at: NOON,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

  /** The QRIS the cashier's Counter took against the whole bill (payments carry one target, never both). */
  const billPayment = async (sessionId: string, amount: number) =>
    (
      await db
        .insertInto("payments")
        .values({
          order_id: null,
          table_session_id: sessionId,
          merchant_payment_method_id: method,
          amount,
          status: "paid",
          idempotency_key: `qris-${sessionId}-${amount}-${++orderNo}`,
          paid_at: NOON,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

  /** `flagRefund` for a bill: no order, the session, pending until staff return it. */
  const flagBillRefund = async (sessionId: string, paymentId: string, amount: number, status = "pending") =>
    (
      await db
        .insertInto("refunds")
        .values({ order_id: null, table_session_id: sessionId, payment_id: paymentId, amount, reason: "QRIS di kasir dibayar setelah tagihannya ditutup; kembalikan ke tamu.", status })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    method = (await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow()).id;
  });

  beforeEach(async () => {
    await db.deleteFrom("refunds").execute();
    await db.deleteFrom("payments").execute();
    await db.deleteFrom("orders").execute();
    await db.deleteFrom("table_sessions").execute();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("tells the guest of every round on the bill how much of a bill-level refund is still pending", async () => {
    const session = await openBill(TABLE_1);
    const [first, second] = [await round(session), await round(session)];
    await flagBillRefund(session, await billPayment(session, 120_000), 40_000);

    expect((await getGuestOrder(db, MERCHANT, first))!.refundPending).toBe(40_000);
    expect((await getGuestOrder(db, MERCHANT, second))!.refundPending).toBe(40_000);
  });

  it("keeps a bill-level refund off another table's order", async () => {
    const [mine, other] = [await openBill(TABLE_1), await openBill(TABLE_2)];
    const order = await round(mine);
    await flagBillRefund(other, await billPayment(other, 60_000), 60_000);

    expect((await getGuestOrder(db, MERCHANT, order))!.refundPending).toBe(0);
  });

  it("stops saying it is pending once staff return the money", async () => {
    const session = await openBill(TABLE_1);
    const order = await round(session);
    const refund = await flagBillRefund(session, await billPayment(session, 30_000), 30_000);
    await db.updateTable("refunds").set({ status: "succeeded", completed_at: NOON }).where("id", "=", refund).execute();

    expect((await getGuestOrder(db, MERCHANT, order))!.refundPending).toBe(0);
  });
});

import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { explainMatch, listLevel1, undoExplained, ReconError, type ReconRow } from "@/server/recon/level1";
import type { ReportScope } from "@/server/reports/scope";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const FILTER = { storeId: null, from: "2026-11-02", to: "2026-11-03", channel: null };

/** Two merchants with Midtrans integrations; payments shaped like the cases of STU-18 (A001 to A012). */
describe.skipIf(!testDatabaseUrl)("Reconciliation level 1 against PostgreSQL", () => {
  let db: Kysely<DB>;
  const a = { merchant: "", tebet: "", bali: "", integration: "", qris: "", cash: "", staff: "" };
  const b = { merchant: "", store: "", integration: "", qris: "", staff: "" };
  const pay: Record<string, string> = {};
  const scopeA: ReportScope = { merchantId: "", storeIds: null };

  const one = async <T,>(query: ReturnType<typeof sql<T>>) => (await query.execute(db)).rows[0];

  async function paid(input: {
    key: string; merchant: string; store: string; integration: string | null; method: string; no: string; date: string; amount: number;
    status?: string; test?: boolean; statusChecked?: boolean; unsigned?: boolean; events?: { status: string; gross: string; fraud?: string }[];
  }) {
    const order = await one(sql<{ id: string }>`
      INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status, subtotal, grand_total, guest_count,
                          is_test, test_expires_at)
      VALUES (${input.merchant}, ${input.store}, 'takeaway', ${input.date}::date, ${input.no}, ${`${input.date}T03:00:00Z`}::timestamptz, 'completed', 'paid',
              ${input.amount}, ${input.amount}, 1, ${input.test ?? false}, ${input.test ? sql`now() + interval '1 day'` : null})
      RETURNING id`);
    const id = randomUUID();
    // A trigger refuses a payment on a test order (ADR-058); this one stands for a row that got through anyway,
    // so the filter in the reconciliation is tested on its own.
    if (input.test) await sql`ALTER TABLE payments DISABLE TRIGGER USER`.execute(db);
    await sql`INSERT INTO payments (id, order_id, integration_id, merchant_payment_method_id, amount, status, provider_ref, idempotency_key, paid_at, verified_via, provider_transaction_id)
              VALUES (${id}, ${order.id}, ${input.integration}, ${input.method}, ${input.amount}, ${input.status ?? "paid"}, ${input.integration ? id : null}, ${randomUUID()},
                      ${input.status && input.status !== "paid" ? null : sql`now()`},
                      ${input.statusChecked ? "status_check" : null}, ${input.statusChecked ? randomUUID() : null})`.execute(db);
    if (input.test) await sql`ALTER TABLE payments ENABLE TRIGGER USER`.execute(db);
    for (const [i, e] of (input.events ?? []).entries()) {
      await sql`INSERT INTO webhook_events (integration_id, external_event_id, event_type, payload, signature_valid)
                VALUES (${input.integration}, ${`${id}:${i}`}, ${e.status},
                        ${JSON.stringify({ order_id: id, transaction_status: e.status, gross_amount: e.gross, fraud_status: e.fraud ?? "accept", transaction_id: randomUUID(), signature_key: "[redacted]" })}::jsonb,
                        ${!input.unsigned})`.execute(db);
    }
    pay[input.key] = id;
    return { orderId: order.id, paymentId: id };
  }

  const settle = (gross: string) => [{ status: "pending", gross }, { status: "settlement", gross }];
  const keyOf = (row: ReconRow) => Object.entries(pay).find(([, id]) => id === row.paymentId)?.[0];
  const byKey = (rows: ReconRow[]) => Object.fromEntries(rows.map((r) => [keyOf(r) ?? r.paymentId, r]));

  beforeAll(async () => {
    db = await freshDatabase();
    const merchant = async (slug: string) => {
      const id = (await one(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES (${slug}, ${slug}) RETURNING id`)).id;
      await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${id})`.execute(db);
      return id;
    };
    const store = async (m: string, code: string, name: string) =>
      (await one(sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name) VALUES (${m}, ${code}, ${name}) RETURNING id`)).id;
    const method = async (m: string, code: string) =>
      (await one(sql<{ id: string }>`INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) VALUES (${m}, ${code}) RETURNING id`)).id;
    const integration = async (m: string) =>
      (await one(sql<{ id: string }>`INSERT INTO integrations (merchant_id, provider_code) VALUES (${m}, 'midtrans') RETURNING id`)).id;
    const staff = async (m: string, email: string) => {
      const user = await one(sql<{ id: string }>`INSERT INTO users (email, full_name) VALUES (${email}, ${email}) RETURNING id`);
      const role = await one(sql<{ id: string }>`INSERT INTO roles (merchant_id, name) VALUES (${m}, 'Owner') RETURNING id`);
      return (await one(sql<{ id: string }>`INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES (${user.id}, ${m}, ${role.id}, 'active') RETURNING id`)).id;
    };

    a.merchant = await merchant("nostro-rec");
    scopeA.merchantId = a.merchant;
    a.tebet = await store(a.merchant, "TEBET", "Tebet");
    a.bali = await store(a.merchant, "CANGGU", "Canggu");
    a.integration = await integration(a.merchant);
    a.qris = await method(a.merchant, "qris");
    a.cash = await method(a.merchant, "cash_at_counter");
    a.staff = await staff(a.merchant, "rina@rec.test");
    b.merchant = await merchant("kopi-lain-rec");
    b.store = await store(b.merchant, "KEMANG", "Kemang");
    b.integration = await integration(b.merchant);
    b.qris = await method(b.merchant, "qris");
    b.staff = await staff(b.merchant, "dani@rec.test");

    const base = { merchant: a.merchant, integration: a.integration, method: a.qris };
    await paid({ ...base, key: "cocok", store: a.tebet, no: "A001", date: "2026-11-02", amount: 241795, events: settle("241795.00") });
    await paid({ ...base, key: "selisih", store: a.tebet, no: "A010", date: "2026-11-02", amount: 55000, events: settle("55500.00") });
    await paid({ ...base, key: "tanpa", store: a.bali, no: "A011", date: "2026-11-03", amount: 41000, events: [] });
    await paid({ ...base, key: "cek", store: a.tebet, no: "A016", date: "2026-11-03", amount: 26000, statusChecked: true, events: [] });
    await paid({ ...base, key: "refund-tabel", store: a.bali, no: "A008", date: "2026-11-03", amount: 40000, events: settle("40000.00") });
    await paid({ ...base, key: "refund-notif", store: a.tebet, no: "A009", date: "2026-11-03", amount: 35000, events: [...settle("35000.00"), { status: "refund", gross: "35000.00" }] });
    await paid({ ...base, key: "tak-bertanda", store: a.tebet, no: "A013", date: "2026-11-03", amount: 12000, events: [{ status: "settlement", gross: "12000.00" }].map((e) => e), unsigned: true });
    await paid({ ...base, key: "uji", store: a.tebet, no: "QA-T001", date: "2026-11-02", amount: 99000, test: true, events: settle("99000.00") });
    await paid({ ...base, key: "belum-lunas", store: a.tebet, no: "A014", date: "2026-11-02", amount: 30000, status: "pending", events: [{ status: "pending", gross: "30000.00" }] });
    await paid({ ...base, key: "luar-rentang", store: a.tebet, no: "A015", date: "2026-10-20", amount: 30000, events: settle("30000.00") });
    await paid({ merchant: a.merchant, integration: null, method: a.cash, key: "tunai", store: a.tebet, no: "QA-A012", date: "2026-11-02", amount: 20000 });
    const refunded = pay["refund-tabel"];
    await sql`INSERT INTO refunds (order_id, payment_id, amount, reason, status)
              SELECT order_id, id, 40000, 'salah pesan', 'succeeded' FROM payments WHERE id = ${refunded}`.execute(db);
    // Merchant B shares the amount and even sends a notification for A's payment id on its own integration.
    await paid({ merchant: b.merchant, integration: b.integration, method: b.qris, key: "b-cocok", store: b.store, no: "A001", date: "2026-11-02", amount: 241795, events: settle("241795.00") });
    await sql`INSERT INTO webhook_events (integration_id, external_event_id, event_type, payload, signature_valid)
              VALUES (${b.integration}, 'spoof', 'settlement', ${JSON.stringify({ order_id: pay["tanpa"], transaction_status: "settlement", gross_amount: "41000.00", fraud_status: "accept" })}::jsonb, true)`.execute(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("lists every paid Midtrans payment of the range with the right status", async () => {
    const rows = byKey(await listLevel1(db, scopeA, FILTER));
    expect(Object.keys(rows).sort()).toEqual(["cek", "cocok", "refund-notif", "refund-tabel", "selisih", "tak-bertanda", "tanpa"]);
    expect(rows.cocok).toMatchObject({ status: "cocok", amount: 241795, actual: 241795, diff: 0, orderNo: "A001", storeName: "Tebet" });
    expect(rows.selisih).toMatchObject({ status: "selisih_jumlah", amount: 55000, actual: 55500, diff: 500 });
    expect(rows.tanpa).toMatchObject({ status: "perlu_dicek", reason: "tanpa_bukti", actual: null });
    expect(rows.cek).toMatchObject({ status: "cocok", reason: "cek_status", amount: 26000, actual: null, diff: 0 });
    expect(rows["refund-tabel"].status).toBe("refund_chargeback");
    expect(rows["refund-notif"].status).toBe("refund_chargeback");
  });

  it("leaves out test orders, cash, unpaid payments and other dates, and ignores unsigned notifications", async () => {
    const rows = byKey(await listLevel1(db, scopeA, FILTER));
    for (const gone of ["uji", "tunai", "belum-lunas", "luar-rentang"]) expect(rows[gone]).toBeUndefined();
    // The unsigned notification is not evidence: that payment is perlu dicek, not cocok.
    expect(rows["tak-bertanda"].status).toBe("perlu_dicek");
    const wide = byKey(await listLevel1(db, scopeA, { ...FILTER, from: "2026-10-01" }));
    expect(wide["luar-rentang"]?.status).toBe("cocok");
    expect(wide["uji"]).toBeUndefined();
  });

  it("never reads another merchant's payments or notifications", async () => {
    const rows = await listLevel1(db, scopeA, FILTER);
    expect(rows.some((r) => r.paymentId === pay["b-cocok"])).toBe(false);
    // B's notification for A's payment id does not make A's payment cocok.
    expect(byKey(rows).tanpa.status).toBe("perlu_dicek");
    const asB = await listLevel1(db, { merchantId: b.merchant, storeIds: null }, FILTER);
    expect(asB.map((r) => r.paymentId)).toEqual([pay["b-cocok"]]);
  });

  it("limits a store manager to the rows of their stores", async () => {
    const rows = await listLevel1(db, { merchantId: a.merchant, storeIds: [a.bali] }, FILTER);
    expect(rows.map((r) => r.orderNo).sort()).toEqual(["A008", "A011"]);
    expect(await listLevel1(db, { merchantId: a.merchant, storeIds: [] }, FILTER)).toEqual([]);
    // A store of another merchant in the filter finds nothing.
    expect(await listLevel1(db, scopeA, { ...FILTER, storeId: b.store })).toEqual([]);
  });

  it("only reads orders, payments, refunds and notifications (H-1)", async () => {
    const snapshot = async () =>
      (
        await sql<{ t: string }>`SELECT (SELECT md5(string_agg(o::text, '' ORDER BY o.id)) FROM orders o) || (SELECT md5(string_agg(p::text, '' ORDER BY p.id)) FROM payments p)
          || (SELECT md5(string_agg(r::text, '' ORDER BY r.id)) FROM refunds r) || (SELECT md5(string_agg(w::text, '' ORDER BY w.id)) FROM webhook_events w) AS t`.execute(db)
      ).rows[0].t;
    const before = await snapshot();
    const rows = await listLevel1(db, scopeA, FILTER);
    await explainMatch(db, { merchantId: a.merchant, storeIds: null, membershipId: a.staff }, byKey(rows).tanpa.matchKey, "dicek");
    expect(await snapshot()).toBe(before);
  });

  it("stores the result once per payment, recomputes without duplicates and drops what no longer applies", async () => {
    const count = async () => Number((await one(sql<{ n: string }>`SELECT count(*) AS n FROM recon_matches WHERE merchant_id = ${a.merchant} AND level = 1 AND business_date BETWEEN '2026-11-02' AND '2026-11-03'`)).n);
    await listLevel1(db, scopeA, FILTER);
    expect(await count()).toBe(7);
    await listLevel1(db, scopeA, FILTER);
    expect(await count()).toBe(7);
    const row = await one(sql<{ status: string; expected_amount: string; diff_amount: string }>`
      SELECT status, expected_amount::text, diff_amount::text FROM recon_matches WHERE payment_id = ${pay["selisih"]}`);
    expect(row).toMatchObject({ status: "selisih_jumlah", expected_amount: "55000", diff_amount: "500" });
    // A payment that stops being paid disappears from the result instead of lingering.
    await sql`UPDATE payments SET status = 'failed' WHERE id = ${pay["tanpa"]}`.execute(db);
    await listLevel1(db, scopeA, FILTER);
    expect(await count()).toBe(6);
    await sql`UPDATE payments SET status = 'paid' WHERE id = ${pay["tanpa"]}`.execute(db);
    await listLevel1(db, scopeA, FILTER);
    expect(await count()).toBe(7);
  });

  it("writes nothing when the range is opened again and nothing changed", async () => {
    await listLevel1(db, scopeA, FILTER);
    const stamps = async () => (await sql<{ s: string }>`SELECT string_agg(payment_id::text || matched_at::text, ',' ORDER BY payment_id) AS s FROM recon_matches WHERE merchant_id = ${a.merchant} AND level = 1`.execute(db)).rows[0]!.s;
    const first = await stamps();
    await listLevel1(db, scopeA, FILTER);
    expect(await stamps()).toBe(first);
  });

  it("keeps one note when the same row is marked twice at the same time", async () => {
    const owner = { merchantId: a.merchant, storeIds: null, membershipId: a.staff };
    const target = byKey(await listLevel1(db, scopeA, FILTER)).selisih;
    await undoExplained(db, owner, target.matchKey, null);
    const count = async () => Number((await one(sql<{ n: string }>`SELECT count(*) AS n FROM recon_resolutions WHERE merchant_id = ${a.merchant} AND match_key = ${target.matchKey}`)).n);
    const before = await count();
    await Promise.all([explainMatch(db, owner, target.matchKey, "satu"), explainMatch(db, owner, target.matchKey, "dua")]);
    expect(await count()).toBe(before + 1);
    await undoExplained(db, owner, target.matchKey, null);
  });

  it("marks a row explained with who and when, undoes it, and keeps the history (R-REK-06)", async () => {
    const owner = { merchantId: a.merchant, storeIds: null, membershipId: a.staff };
    const target = byKey(await listLevel1(db, scopeA, FILTER)).selisih;
    expect(target.explained).toBeNull();
    await explainMatch(db, owner, target.matchKey, "sudah dijelaskan owner");
    const after = byKey(await listLevel1(db, scopeA, FILTER)).selisih;
    expect(after.status).toBe("selisih_jumlah");
    expect(after.diff).toBe(500);
    expect(after.explained).toMatchObject({ note: "sudah dijelaskan owner", by: a.staff });
    await undoExplained(db, owner, target.matchKey, null);
    expect(byKey(await listLevel1(db, scopeA, FILTER)).selisih.explained).toBeNull();
    await explainMatch(db, owner, target.matchKey, null);
    const history = await sql<{ action: string }>`SELECT action FROM recon_resolutions WHERE merchant_id = ${a.merchant} ORDER BY acted_at, id`.execute(db);
    expect(history.rows.map((r) => r.action).slice(-3)).toEqual(["explained", "undone", "explained"]);
  });

  it("refuses to mark rows of another merchant or another store, and bad input", async () => {
    const rowsA = byKey(await listLevel1(db, scopeA, FILTER));
    await expect(explainMatch(db, { merchantId: b.merchant, storeIds: null, membershipId: b.staff }, rowsA.selisih.matchKey, null)).rejects.toBeInstanceOf(ReconError);
    await expect(explainMatch(db, { merchantId: a.merchant, storeIds: [a.bali], membershipId: a.staff }, rowsA.selisih.matchKey, null)).rejects.toBeInstanceOf(ReconError);
    await expect(explainMatch(db, { merchantId: a.merchant, storeIds: null, membershipId: a.staff }, "1:not-a-payment", null)).rejects.toBeInstanceOf(ReconError);
    await expect(explainMatch(db, { merchantId: a.merchant, storeIds: null, membershipId: a.staff }, rowsA.selisih.matchKey, "x".repeat(301))).rejects.toBeInstanceOf(ReconError);
    // A row that is already cocok needs no explanation.
    await expect(explainMatch(db, { merchantId: a.merchant, storeIds: null, membershipId: a.staff }, rowsA.cocok.matchKey, null)).rejects.toBeInstanceOf(ReconError);
    const none = await sql<{ n: string }>`SELECT count(*) AS n FROM recon_resolutions WHERE merchant_id = ${b.merchant}`.execute(db);
    expect(Number(none.rows[0].n)).toBe(0);
  });

  it("holds integer rupiah only: amount columns are bigint with no float or numeric", async () => {
    const cols = await sql<{ table_name: string; column_name: string; data_type: string }>`
      SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE table_name IN ('recon_matches','recon_settings') AND column_name LIKE '%amount%'`.execute(db);
    expect(cols.rows.length).toBeGreaterThanOrEqual(4);
    expect(cols.rows.every((c) => c.data_type === "bigint")).toBe(true);
  });
});

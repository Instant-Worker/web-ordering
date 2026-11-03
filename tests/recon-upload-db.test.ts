import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { MIDTRANS_PRESETS } from "@/server/payments/midtrans/recon-presets";
import { ReconError } from "@/server/recon/level1";
import { listLevel2, saveLateRules } from "@/server/recon/level2";
import { importReport, lastUpload, previewReport, savedMap } from "@/server/recon/upload";
import type { ReportScope } from "@/server/reports/scope";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const FILTER = { storeId: null, from: "2026-11-02", to: "2026-11-03", channel: null };
const TODAY = "2026-11-09";
const MAP = MIDTRANS_PRESETS.payout_report;
const bytes = (s: string) => new TextEncoder().encode(s);
const HEAD = "order_id,gross,mdr,net,settlement_date";

describe.skipIf(!testDatabaseUrl)("Reconciliation level 2 and report upload against PostgreSQL", () => {
  let db: Kysely<DB>;
  const a = { merchant: "", tebet: "", canggu: "", integration: "", method: "", staff: "" };
  const b = { merchant: "", store: "", integration: "", method: "", staff: "" };
  const pay: Record<string, string> = {};
  const scopeA = (): ReportScope => ({ merchantId: a.merchant, storeIds: null });
  const scopeB = (): ReportScope => ({ merchantId: b.merchant, storeIds: null });
  const actorA = () => ({ merchantId: a.merchant, membershipId: a.staff });
  const actorB = () => ({ merchantId: b.merchant, membershipId: b.staff });
  const one = async <T,>(q: ReturnType<typeof sql<T>>) => (await q.execute(db)).rows[0];
  const count = async (table: "recon_settlement_lines" | "recon_uploads", merchant: string) =>
    Number((await db.selectFrom(table).select((eb) => eb.fn.countAll<string>().as("n")).where("merchant_id", "=", merchant).executeTakeFirstOrThrow()).n);
  const rowsOf = async (scope: ReportScope, filter = FILTER) => Object.fromEntries((await listLevel2(db, scope, filter, TODAY)).rows.map((r) => [r.orderNo, r]));

  async function paid(m: typeof a | typeof b, store: string, no: string, date: string, amount: number, test = false) {
    const order = await one(sql<{ id: string }>`
      INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status, subtotal, grand_total, guest_count, is_test, test_expires_at)
      VALUES (${m.merchant}, ${store}, 'takeaway', ${date}::date, ${no}, ${`${date}T03:00:00Z`}::timestamptz, 'completed', 'paid', ${amount}, ${amount}, 1, ${test},
              ${test ? sql`now() + interval '1 day'` : null})
      RETURNING id`);
    const id = randomUUID();
    if (test) await sql`ALTER TABLE payments DISABLE TRIGGER USER`.execute(db);
    await sql`INSERT INTO payments (id, order_id, integration_id, merchant_payment_method_id, amount, status, provider_ref, idempotency_key, paid_at)
              VALUES (${id}, ${order.id}, ${m.integration}, ${m.method}, ${amount}, 'paid', ${id}, ${randomUUID()}, now())`.execute(db);
    if (test) await sql`ALTER TABLE payments ENABLE TRIGGER USER`.execute(db);
    pay[`${m === a ? "a" : "b"}:${no}`] = id;
  }

  /** A payout report for merchant A, with the shapes of STU-18: a good one, a wrong amount, a missing one, a double, a stranger. */
  const reportA = () =>
    [
      HEAD,
      `${pay["a:A001"]},241795,1500,240295,2026-11-04`,
      `${pay["a:A010"]},55500,400,55100,2026-11-04`,
      `${pay["a:A020"]},30000,200,29800,2026-11-04`,
      `${pay["a:A020"]},30000,200,29700,2026-11-04`,
      `${pay["a:A030"]},12000,100,11900,2026-11-04`,
      `${pay["a:QA-T001"]},99000,0,99000,2026-11-04`,
      `${pay["b:A001"]},241795,1500,240295,2026-11-04`,
      `ORPHAN-1,5000,0,5000,2026-11-04`,
    ].join("\n");

  beforeAll(async () => {
    db = await freshDatabase();
    const merchant = async (slug: string) => {
      const id = (await one(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES (${slug}, ${slug}) RETURNING id`)).id;
      await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${id})`.execute(db);
      return id;
    };
    const store = async (m: string, code: string, name: string) => (await one(sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name) VALUES (${m}, ${code}, ${name}) RETURNING id`)).id;
    const staff = async (m: string, email: string) => {
      const user = await one(sql<{ id: string }>`INSERT INTO users (email, full_name) VALUES (${email}, ${email}) RETURNING id`);
      const role = await one(sql<{ id: string }>`INSERT INTO roles (merchant_id, name) VALUES (${m}, 'Owner') RETURNING id`);
      return (await one(sql<{ id: string }>`INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES (${user.id}, ${m}, ${role.id}, 'active') RETURNING id`)).id;
    };
    for (const [m, slug, tag] of [[a, "nostro-up", "a"], [b, "kopi-lain-up", "b"]] as const) {
      m.merchant = await merchant(slug);
      m.integration = (await one(sql<{ id: string }>`INSERT INTO integrations (merchant_id, provider_code) VALUES (${m.merchant}, 'midtrans') RETURNING id`)).id;
      m.method = (await one(sql<{ id: string }>`INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) VALUES (${m.merchant}, 'qris') RETURNING id`)).id;
      m.staff = await staff(m.merchant, `owner@${tag}.test`);
    }
    a.tebet = await store(a.merchant, "TEBET", "Tebet");
    a.canggu = await store(a.merchant, "CANGGU", "Canggu");
    b.store = await store(b.merchant, "KEMANG", "Kemang");
    await paid(a, a.tebet, "A001", "2026-11-02", 241795);
    await paid(a, a.tebet, "A010", "2026-11-02", 55000);
    await paid(a, a.tebet, "A011", "2026-11-02", 41000);
    await paid(a, a.tebet, "A020", "2026-11-02", 30000);
    await paid(a, a.canggu, "A030", "2026-11-03", 12000);
    await paid(a, a.tebet, "QA-T001", "2026-11-02", 99000, true);
    await paid(b, b.store, "A001", "2026-11-02", 241795);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("judges nothing before a report is uploaded", async () => {
    const view = await listLevel2(db, scopeA(), FILTER, TODAY);
    expect(view).toMatchObject({ hasData: false, rows: [], unknown: [] });
    expect(await lastUpload(db, a.merchant)).toEqual({ at: null, stale: true });
  });

  it("previews without writing, then imports with every status of the plan", async () => {
    const preview = previewReport(bytes(reportA()), MAP, "payout_report");
    expect(preview).toMatchObject({ rowCount: 8, errorCount: 0 });
    expect(await count("recon_uploads", a.merchant)).toBe(0);
    const before = await one(sql<{ n: string }>`SELECT (SELECT count(*) FROM orders)::text || ':' || (SELECT count(*) FROM payments)::text || ':' || (SELECT coalesce(sum(amount),0) FROM payments)::text AS n`);

    const r = await importReport(db, actorA(), "payout_report", bytes(reportA()), MAP);
    expect(r).toMatchObject({ duplicateFile: null, rowCount: 8, added: 8, skipped: 0, errorCount: 0 });
    const view = await listLevel2(db, scopeA(), FILTER, TODAY);
    const rows = Object.fromEntries(view.rows.map((x) => [x.orderNo, x]));
    expect(Object.keys(rows).sort()).toEqual(["A001", "A010", "A011", "A020", "A030"]);
    expect(rows.A001).toMatchObject({ status: "cocok", fee: 1500, net: 240295, settledOn: "2026-11-04", diff: 0 });
    expect(rows.A010).toMatchObject({ status: "selisih_jumlah", reason: "jumlah_beda", amount: 55000, actual: 55500, diff: 500 });
    expect(rows.A011).toMatchObject({ status: "belum_dicairkan", reason: "belum_ada_di_laporan", actual: null, fee: null, lateDays: 3 });
    expect(rows.A020).toMatchObject({ status: "selisih_jumlah", reason: "tercatat_dua_kali" });
    expect(rows.A030).toMatchObject({ status: "cocok", storeName: "Canggu" });
    // The test order never shows, and its line is not "unknown"; the other merchant's payment and a stranger are.
    expect(view.unknown.map((u) => u.orderId).sort()).toEqual(["ORPHAN-1", pay["b:A001"]].sort());
    expect(view.unknownCount).toBe(2);
    expect(view.coverage).toEqual({ from: "2026-11-04", to: "2026-11-04" });
    // Reading and importing change nothing in orders or payments.
    expect(await one(sql<{ n: string }>`SELECT (SELECT count(*) FROM orders)::text || ':' || (SELECT count(*) FROM payments)::text || ':' || (SELECT coalesce(sum(amount),0) FROM payments)::text AS n`)).toEqual(before);
    expect((await lastUpload(db, a.merchant)).stale).toBe(false);
  });

  it("the same file again, under any name, writes nothing and says when it came in", async () => {
    const again = await importReport(db, actorA(), "payout_report", bytes(reportA()), MAP);
    expect(again.duplicateFile?.at).toBeInstanceOf(Date);
    expect(again).toMatchObject({ added: 0, skipped: 0 });
    expect(await count("recon_uploads", a.merchant)).toBe(1);
    expect(await count("recon_settlement_lines", a.merchant)).toBe(8);
  });

  it("a different file with the same rows (reordered, spaced) adds nothing; an overlapping file adds only the new rows", async () => {
    const lines = reportA().split("\n");
    const shuffled = [lines[0], ...lines.slice(1).reverse()].join("\r\n");
    const same = await importReport(db, actorA(), "payout_report", bytes(` \n${shuffled}\n`), MAP);
    expect(same).toMatchObject({ duplicateFile: null, added: 0, skipped: 8 });
    const overlap = await importReport(db, actorA(), "payout_report", bytes([HEAD, lines[1], `${pay["a:A011"]},41000,300,40700,2026-11-06`].join("\n")), MAP);
    expect(overlap).toMatchObject({ added: 1, skipped: 1 });
    expect(await count("recon_settlement_lines", a.merchant)).toBe(9);
    // The late payment now shows up as paid out.
    expect((await rowsOf(scopeA())).A011).toMatchObject({ status: "cocok", fee: 300, settledOn: "2026-11-06" });
  });

  it("the same row in the other report is a separate line, and one line in each report is not a double", async () => {
    const r = await importReport(db, actorA(), "transaction_report", bytes([HEAD, `${pay["a:A001"]},241795,1500,240295,2026-11-04`].join("\n")), MIDTRANS_PRESETS.transaction_report);
    expect(r.added).toBe(1);
    expect((await rowsOf(scopeA())).A001.status).toBe("cocok");
  });

  it("two uploads of one file at once leave one upload and one set of lines", async () => {
    const text = bytes([HEAD, `${pay["a:A010"]},55000,400,54600,2026-11-07`, `${pay["a:A030"]},12000,100,11900,2026-11-07`].join("\n"));
    const [x, y] = await Promise.all([importReport(db, actorA(), "payout_report", text, MAP), importReport(db, actorA(), "payout_report", text, MAP)]);
    expect([x, y].filter((r) => r.duplicateFile).length).toBe(1);
    expect(await count("recon_uploads", a.merchant)).toBe(5);
    expect(await count("recon_settlement_lines", a.merchant)).toBe(12);
  });

  it("a file with no readable row, or a bad encoding, is refused with a message and is not remembered", async () => {
    const bad = bytes([HEAD, "X1,abc,0,0,2026-11-04", "X2,12.5,0,0,2026-11-04"].join("\n"));
    await expect(importReport(db, actorA(), "payout_report", bad, MAP)).rejects.toThrow(/Tidak ada baris yang bisa dibaca.*baris ke-2/);
    await expect(importReport(db, actorA(), "payout_report", new Uint8Array([0xff, 0xfe, 0, 0]), MAP)).rejects.toBeInstanceOf(ReconError);
    await expect(importReport(db, actorA(), "payout_report", bytes("a,b\n1,2"), MAP)).rejects.toThrow("Kolom tidak ditemukan");
    expect(await count("recon_uploads", a.merchant)).toBe(5);
    // The same bytes work once the map is corrected: the refusal did not block them.
    const fixed = await importReport(db, actorA(), "payout_report", bad, { ...MAP, gross: "net" });
    expect(fixed).toMatchObject({ duplicateFile: null, added: 2 });
  });

  it("good rows go in when others are bad, and the bad ones are kept as a sample on the upload", async () => {
    const mixed = bytes([HEAD, "M1,1000,0,1000,2026-11-08", "M2,1.5,0,0,2026-11-08", ",1000,0,1000,2026-11-08"].join("\n"));
    const r = await importReport(db, actorA(), "payout_report", mixed, MAP);
    expect(r).toMatchObject({ added: 1, errorCount: 2 });
    const up = await db.selectFrom("recon_uploads").select(["errors", "error_count", "ok_count", "row_count", "byte_size"]).where("merchant_id", "=", a.merchant).orderBy("created_at", "desc").executeTakeFirstOrThrow();
    expect(up).toMatchObject({ error_count: 2, ok_count: 1, row_count: 3 });
    expect(up.errors).toEqual([{ row: 3, reason: "jumlah kotor bukan rupiah bulat" }, { row: 4, reason: "id pesanan dan id transaksi kosong" }]);
  });

  it("keeps the last map used per merchant and kind, and falls back to the preset", async () => {
    const custom = { ...MAP, gross: "Gross Amount" };
    await importReport(db, actorA(), "transaction_report", bytes(`order_id,Gross Amount,mdr,net,settlement_date\nZ1,500,0,500,2026-11-08`), custom);
    expect(await savedMap(db, a.merchant, "transaction_report")).toEqual({ map: custom, saved: true });
    expect((await savedMap(db, a.merchant, "payout_report")).saved).toBe(true);
    expect(await savedMap(db, b.merchant, "transaction_report")).toEqual({ map: MIDTRANS_PRESETS.transaction_report, saved: false });
  });

  it("merchant B uploads the very same file without being refused, and never matches or changes merchant A", async () => {
    const linesA = await count("recon_settlement_lines", a.merchant);
    const text = bytes(reportA());
    const r = await importReport(db, actorB(), "payout_report", text, MAP);
    expect(r).toMatchObject({ duplicateFile: null, added: 8 });
    expect(await count("recon_settlement_lines", a.merchant)).toBe(linesA);
    const rowsB = await rowsOf(scopeB());
    // B has one payment; its id appears in the file, the other ids are strangers to B.
    expect(Object.keys(rowsB)).toEqual(["A001"]);
    expect(rowsB.A001).toMatchObject({ status: "cocok", amount: 241795 });
    const viewB = await listLevel2(db, scopeB(), FILTER, TODAY);
    expect(viewB.unknownCount).toBe(7);
    expect(viewB.unknown.map((u) => u.orderId)).not.toContain(pay["b:A001"]);
    // A line of A naming B's payment id does not make it B's match in A's list, and A's rows never include B's.
    expect(Object.keys(await rowsOf(scopeA())).sort()).toEqual(["A001", "A010", "A011", "A020", "A030"]);
    expect(await db.selectFrom("recon_uploads").select("id").where("merchant_id", "=", b.merchant).execute()).toHaveLength(1);
  });

  it("a store-limited viewer sees only the rows of their stores and no lines without a store", async () => {
    const limited = await listLevel2(db, { merchantId: a.merchant, storeIds: [a.canggu] }, FILTER, TODAY);
    expect(limited.rows.map((x) => x.orderNo)).toEqual(["A030"]);
    expect(limited.unknown).toEqual([]);
    expect(limited.unknownCount).toBe(0);
    expect((await listLevel2(db, { merchantId: a.merchant, storeIds: [] }, FILTER, TODAY)).rows).toEqual([]);
    expect((await listLevel2(db, { merchantId: a.merchant, storeIds: [a.canggu] }, { ...FILTER, storeId: a.tebet }, TODAY)).rows).toEqual([]);
  });

  it("the late limit is a setting per merchant and per method group", async () => {
    const pending = (await listLevel2(db, scopeA(), { ...FILTER, to: "2026-11-02" }, TODAY)).rows.map((x) => x.status);
    expect(pending).not.toContain("belum_dicairkan"); // A011 was paid out by now
    await db.deleteFrom("recon_settlement_lines").where("merchant_id", "=", a.merchant).where("provider_order_id", "=", pay["a:A011"]).execute();
    expect((await rowsOf(scopeA())).A011.status).toBe("belum_dicairkan");
    await saveLateRules(db, a.merchant, { default: 10, groups: {} });
    expect((await rowsOf(scopeA())).A011).toMatchObject({ status: "menunggu", lateDays: 10 });
    await saveLateRules(db, a.merchant, { default: 10, groups: { qris: 1 } });
    expect((await rowsOf(scopeA())).A011).toMatchObject({ status: "belum_dicairkan", lateDays: 1 });
    expect((await listLevel2(db, scopeB(), FILTER, TODAY)).lateDays).toEqual({ default: 3, groups: {} });
    await saveLateRules(db, a.merchant, { default: 3, groups: {} });
  });

  it("the database refuses a line under another merchant's upload, a line without a key, and a repeated row hash", async () => {
    const up = await db.selectFrom("recon_uploads").select("id").where("merchant_id", "=", b.merchant).executeTakeFirstOrThrow();
    const hash = "a".repeat(64);
    const line = (over: Record<string, unknown>) =>
      sql`INSERT INTO recon_settlement_lines (merchant_id, upload_id, source, report_kind, row_no, row_hash, provider_order_id, gross_amount)
          VALUES (${over.merchant ?? a.merchant}, ${over.upload ?? up.id}, 'midtrans', 'payout_report', 1, ${over.hash ?? hash}, ${over.order === undefined ? "K1" : over.order}, 1)`.execute(db);
    await expect(line({})).rejects.toThrow(/foreign key/);
    const own = await db.selectFrom("recon_uploads").select("id").where("merchant_id", "=", a.merchant).executeTakeFirstOrThrow().catch(async () => (await db.selectFrom("recon_uploads").select("id").where("merchant_id", "=", a.merchant).limit(1).executeTakeFirstOrThrow()));
    await expect(line({ upload: own.id, order: null })).rejects.toThrow(/check/);
    await line({ upload: own.id });
    await expect(line({ upload: own.id })).rejects.toThrow(/unique/);
  });
});

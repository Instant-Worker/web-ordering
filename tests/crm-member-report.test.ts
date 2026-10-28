import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { canSeeFullContact, fullContactAllowed } from "@/app/admin/(app)/m/[merchant]/crm/_lib/contact";
import { maskEmail, reportContact } from "@/server/crm/contact";
import { CSV_BOM, csvCell, csvLine, toCsv } from "@/server/crm/csv";
import { crmDb, type CrmDb } from "@/server/crm/db";
import {
  DEFAULT_MEMBER_SORT,
  LEDGER_KINDS,
  exportIsCapped,
  REPORT_EXPORT_LIMIT,
  listMemberReport,
  listPointLedger,
  memberFilterParams,
  memberReportCsv,
  parseMemberFilters,
  parsePage,
  parsePointsFilters,
  loyaltyExportColumns,
  pointLedgerCsv,
  pointsFilterParams,
  pointsSummary,
  wantsFullContact,
  type MemberFilters,
  type PointsFilters,
} from "@/server/crm/member-report";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { adjustPoints, creditPoints, debitPoints, expirePoints } from "@/server/crm/points";
import { DEFAULT_PROGRAM, listTiers, readProgram } from "@/server/crm/program";
import { crmOverview } from "@/server/crm/reports";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type LineSpec, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const day = 86_400_000;
const T0 = new Date("2026-03-02T04:00:00Z"); // 11:00 WIB, Monday 2 March 2026
const at = (days: number) => new Date(T0.getTime() + days * day);
const NOW = new Date("2026-10-06T05:00:00Z"); // 12:00 WIB, 6 October 2026

describe("report filters from the URL", () => {
  it("keeps valid member filters and drops the rest", () => {
    const tier = randomUUID();
    const filters = parseMemberFilters(
      new URLSearchParams({
        q: "  rani ",
        tier,
        store: "not-a-uuid",
        joined_from: "2026-02-30",
        joined_to: "2026-03-31",
        points_min: "1.000",
        points_max: "abc",
        spend_min: "500000",
        spend_max: "100000",
        sort: "spend",
        dir: "asc",
      }),
    );
    expect(filters).toEqual({
      search: "rani",
      tierId: tier,
      storeId: undefined,
      joinedFrom: undefined,
      joinedTo: "2026-03-31",
      pointsMin: 1000,
      pointsMax: undefined,
      spendMin: 100000,
      spendMax: 500000,
      sort: "spend",
      dir: "asc",
    });
  });

  it("falls back to the newest visit first and leaves defaults out of links", () => {
    const filters = parseMemberFilters({ sort: "drop table", dir: "asc", joined_from: "2026-05-01", joined_to: "2026-04-01" });
    expect(filters.sort).toBe("last_visit");
    expect(filters.dir).toBe("desc");
    expect([filters.joinedFrom, filters.joinedTo]).toEqual(["2026-04-01", "2026-05-01"]);
    expect(memberFilterParams(filters).toString()).toBe("joined_from=2026-04-01&joined_to=2026-05-01");
    const sorted = parseMemberFilters({ sort: "name", dir: "sideways" });
    expect(memberFilterParams(sorted).toString()).toBe("sort=name&dir=desc");
    expect(parseMemberFilters(memberFilterParams({ ...filters, pointsMin: 0, search: "a,b" }))).toEqual({ ...filters, pointsMin: 0, search: "a,b" });
  });

  it("reads the page and the full-contact request", () => {
    expect(parsePage({ page: "3" })).toBe(3);
    expect(parsePage({ page: "-2" })).toBe(1);
    expect(parsePage({ page: "1.5" })).toBe(1);
    expect(parsePage(new URLSearchParams())).toBe(1);
    expect(wantsFullContact({ contact: "full" })).toBe(true);
    expect(wantsFullContact({ contact: "yes" })).toBe(false);
  });

  it("defaults the points period to the last 30 days in Jakarta and caps it at a year", () => {
    // 23:30 WIB on 5 October is still 5 October in Jakarta, though 6 October has begun nowhere.
    expect(parsePointsFilters({}, new Date("2026-10-05T16:30:00Z"))).toMatchObject({ from: "2026-09-06", to: "2026-10-05" });
    expect(parsePointsFilters({}, new Date("2026-10-05T17:30:00Z"))).toMatchObject({ from: "2026-09-07", to: "2026-10-06" });
    expect(parsePointsFilters({ from: "2026-09-30", to: "2026-09-01" }, NOW)).toMatchObject({ from: "2026-09-01", to: "2026-09-30" });
    expect(parsePointsFilters({ from: "2020-01-01", to: "2026-06-30" }, NOW)).toMatchObject({ from: "2025-06-30", to: "2026-06-30" });
    const member = randomUUID();
    const filters = parsePointsFilters({ kind: "adjust", member, q: "rani" }, NOW);
    expect(filters).toMatchObject({ kind: "adjust", customerId: member, search: "rani" });
    expect(parsePointsFilters({ kind: "steal", member: "1 OR 1=1" }, NOW)).toMatchObject({ kind: undefined, customerId: undefined });
    expect(parsePointsFilters(pointsFilterParams(filters), NOW)).toEqual(filters);
  });
});

describe("a stamp card's filters from the URL (Hermes on #604)", () => {
  it("ignores a level, the Level tertinggi chip and the level sort, as the screen hides them", () => {
    const tier = "8f1c9a52-6a3e-4c1b-9d55-0e7a3b2f1c40";
    const rows: { case: string; params: Record<string, string>; points: Partial<MemberFilters>; stamps: Partial<MemberFilters> }[] = [
      { case: "level sort", params: { sort: "tier", dir: "asc" }, points: { sort: "tier", dir: "asc" }, stamps: { sort: DEFAULT_MEMBER_SORT.sort, dir: DEFAULT_MEMBER_SORT.dir } },
      { case: "level filter", params: { tier }, points: { tierId: tier }, stamps: { tierId: undefined } },
      { case: "Level tertinggi chip", params: { filter: "top_level" }, points: { filter: "top_level" }, stamps: { filter: undefined } },
      { case: "other sorts and chips stay", params: { sort: "points", dir: "asc", filter: "lapsed" }, points: { sort: "points", dir: "asc", filter: "lapsed" }, stamps: { sort: "points", dir: "asc", filter: "lapsed" } },
    ];
    for (const row of rows) {
      expect(parseMemberFilters(row.params), `${row.case} (points)`).toMatchObject(row.points);
      expect(parseMemberFilters(row.params, "points"), `${row.case} (points, named)`).toMatchObject(row.points);
      expect(parseMemberFilters(row.params, "stamps"), `${row.case} (stamps)`).toMatchObject(row.stamps);
    }
  });

  it("is what the report, its export and Daftar pelanggan read", async () => {
    const { readFileSync } = await import("node:fs");
    const crmUi = "src/app/admin/(app)/m/[merchant]/crm";
    expect(readFileSync(`${crmUi}/reports/page.tsx`, "utf8")).toContain("parseMemberFilters(query, program.mode)");
    expect(readFileSync(`${crmUi}/reports/export/route.ts`, "utf8")).toContain("parseMemberFilters(search, program.mode)");
    const list = readFileSync(`${crmUi}/customers/page.tsx`, "utf8");
    expect(list).toContain("const tierId = !stampMode && tiers.some((t) => t.id === query.tier) ? query.tier : undefined;");
    expect(list).toContain("const filters = customerFiltersFor(program.mode);");
    const { customerFiltersFor } = await import("@/server/crm/customers");
    expect(customerFiltersFor("stamps").map((f) => f.key)).toEqual(["all", "new", "lapsed", "birthday"]);
    expect(customerFiltersFor("points").map((f) => f.key)).toEqual(["all", "new", "lapsed", "top_level", "birthday"]);
  });
});

describe("contact in reports", () => {
  it("masks phone numbers and emails unless full contact is allowed", () => {
    expect(reportContact("+6281211110001", "rani@example.com", false)).toBe("0812****0001");
    expect(reportContact("+6281211110001", null, true)).toBe("0812-1111-0001");
    expect(reportContact("+6591234567", null, false)).toBe("+6591****4567");
    expect(reportContact(null, "dimas.wijaya@example.com", false)).toBe("d***@example.com");
    expect(reportContact(null, "dimas.wijaya@example.com", true)).toBe("dimas.wijaya@example.com");
    expect(reportContact(null, null, true)).toBe("");
    expect(maskEmail("ab@example.com")).toBe("a***@example.com");
    expect(maskEmail("broken")).toBe("***");
  });

  it("shows full contact only to staff who may edit profiles, and only when they ask", () => {
    const reader = { permissions: new Set(["crm.read"]) };
    const editor = { permissions: new Set(["crm.read", "crm.write"]) };
    const platform = { isPlatformAdmin: true, permissions: new Set<string>() };
    expect(canSeeFullContact(reader)).toBe(false);
    expect(fullContactAllowed(reader, true)).toBe(false);
    expect(fullContactAllowed(editor, false)).toBe(false);
    expect(fullContactAllowed(editor, true)).toBe(true);
    expect(fullContactAllowed(platform, true)).toBe(true);
  });
});

describe("CSV", () => {
  it("quotes commas, quotes and line breaks, and keeps numbers as numbers", () => {
    expect(csvCell('Sari "Kopi", Lestari')).toBe('"Sari ""Kopi"", Lestari"');
    expect(csvCell("baris\nkedua")).toBe('"baris\nkedua"');
    expect(csvCell(-30)).toBe("-30");
    expect(csvCell(null)).toBe("");
    expect(csvCell(Number.NaN)).toBe("");
    expect(csvLine(["a", 1, undefined])).toBe("a,1,\r\n");
  });

  it("stops a spreadsheet from running a value as a formula", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+62 812")).toBe("'+62 812");
    expect(csvCell("-5")).toBe("'-5");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("Rani")).toBe("Rani");
    // Leading spaces and line breaks do not hide a formula from a spreadsheet.
    expect(csvCell(" =1+1")).toBe("' =1+1");
    expect(csvCell("   @SUM(A1)")).toBe("'   @SUM(A1)");
    expect(csvCell("\n=1+1")).toBe('"\'\n\'=1+1"');
    expect(csvCell("\r\n+62 812")).toBe('"\'\r\n\'+62 812"');
    // A formula after an interior line break is guarded too (#147).
    expect(csvCell("Rani\n=HYPERLINK(\"http://x\")")).toBe('"Rani\n\'=HYPERLINK(""http://x"")"');
    // U+2028/U+2029 are quoted like CR and LF (review of #276).
    expect(csvCell("Rani\u2028=1")).toBe('"Rani\u2028\'=1"');
    expect(csvCell("Rani\u2029teman")).toBe('"Rani\u2029teman"');
    expect(csvCell("Rani =1")).toBe("Rani =1");
  });

  it("starts with a byte-order mark and ends each row with CRLF", () => {
    const csv = toCsv(["Nama", "Poin"], [["Rani", 10]]);
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    expect(csv).toBe(`${CSV_BOM}Nama,Poin\r\nRani,10\r\n`);
  });
});

describe.skipIf(!testDatabaseUrl)("CRM member and points reports against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  let rani: string;
  let dimas: string;
  let sari: string;
  let otherRani: string;
  let gold: string;
  let otherGold: string;
  const membershipId = randomUUID();
  const storeName = (id: string | null) => (id === menu.storeIds[0] ? "Tebet" : id === menu.storeIds[1] ? "Blok M" : "");
  const filters = (input: Partial<MemberFilters> = {}): MemberFilters => ({ ...parseMemberFilters({}), ...input });
  const march = (input: Partial<PointsFilters> = {}): PointsFilters => ({ from: "2026-03-01", to: "2026-03-31", ...input });

  const order = async (m: Menu, contact: { phone?: string; email?: string; name: string }, storeIndex: number, lines: LineSpec[], days: number) =>
    (await applyOrderSnapshot(crm, orderSnapshot(m, { ...contact, storeIndex, lines, at: at(days) }), at(days), { rewardOnSale: ALWAYS_ON_SALE })).customerId!;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kopi-lain");

    // Rani joins at Tebet, later also orders at Blok M. Dimas has only an email and orders at Blok M.
    // Sari joins later at Tebet. The other merchant has a customer with Rani's number, who spends more.
    rani = await order(menu, { phone: "081211110001", name: "Rani Putri" }, 0, [{ dish: "Rice Bowl Beef Teriyaki", qty: 4 }], 0);
    await order(menu, { phone: "081211110001", name: "Rani Putri" }, 1, [{ dish: "Nasi Ayam Sambal Matah", qty: 2 }], 10);
    dimas = await order(menu, { email: "dimas.wijaya@example.com", name: "Dimas Wijaya" }, 1, [{ dish: "Kopi Susu", qty: 2 }, { dish: "Croissant" }], 3);
    sari = await order(menu, { phone: "081211110003", name: "Sari Lestari" }, 0, [{ dish: "Matcha Latte", qty: 3 }], 20);
    otherRani = await order(other, { phone: "081211110001", name: "Rani Putri" }, 0, [{ dish: "Rice Bowl Beef Teriyaki", qty: 10 }], 1);

    // Tiers move with spend; pin them so the test reads one tier each.
    gold = (await listTiers(crm, menu.merchantId)).find((t) => t.name === "Gold")!.id;
    otherGold = (await listTiers(crm, other.merchantId)).find((t) => t.name === "Gold")!.id;
    await crm.updateTable("crm_customers").set({ tier_id: gold }).where("id", "=", rani).execute();
    await crm.updateTable("crm_customers").set({ tier_id: otherGold }).where("id", "=", otherRani).execute();
    // A name typed at checkout can hold anything, including a formula and a comma.
    await crm.updateTable("crm_customers").set({ full_name: '=Sari "Kopi", Lestari' }).where("id", "=", sari).execute();

    await adjustPoints(crm, { merchantId: menu.merchantId, customerId: rani, points: 50, note: "Kompensasi pesanan telat", membershipId, now: at(12) });
    await adjustPoints(crm, { merchantId: other.merchantId, customerId: otherRani, points: 999, note: "Merchant lain", membershipId, now: at(12) });
    await crm.transaction().execute((trx) =>
      debitPoints(trx, { merchantId: menu.merchantId, customerId: rani, kind: "redeem", points: 30, idempotencyKey: "redeem:test:1", now: at(15) }),
    );
    // Dimas's points run out on day 25; nobody else's lots are due.
    await crm.updateTable("crm_point_lots").set({ expires_at: at(25) }).where("customer_id", "=", dimas).execute();
    await expirePoints(crm, at(26));
    // Sari gets every other kind: a bonus, points given back from a cancelled redemption, and points
    // taken back after a refund.
    await crm.transaction().execute(async (trx) => {
      await creditPoints(trx, { merchantId: menu.merchantId, customerId: sari, kind: "bonus", points: 15, idempotencyKey: "bonus:test:1", now: at(21), expiresAt: at(400) });
      await creditPoints(trx, { merchantId: menu.merchantId, customerId: sari, kind: "restore", points: 5, idempotencyKey: "restore:test:1", now: at(22), expiresAt: at(400) });
      await debitPoints(trx, { merchantId: menu.merchantId, customerId: sari, kind: "reverse", points: 3, idempotencyKey: "reverse:test:1", now: at(23) });
    });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("lists only the merchant's members, with first store, visits and spend", async () => {
    const result = await listMemberReport(crm, menu.merchantId, filters({ sort: "joined", dir: "asc" }), { scope: null });
    expect(result.total).toBe(3);
    expect(result.items.map((r) => r.id)).toEqual([rani, dimas, sari]);
    const row = result.items[0];
    expect(row).toMatchObject({ name: "Rani Putri", phone: "+6281211110001", visits: 2, totalSpent: 4 * 55000 + 2 * 48000 });
    expect(row.firstStoreId).toBe(menu.storeIds[0]);
    expect(row.tierName).toBe("Gold");
    expect(result.items.some((r) => r.id === otherRani)).toBe(false);
  });

  it("filters by tier, first store, join date, points, spend and search", async () => {
    const ids = async (input: Partial<MemberFilters>, scope: readonly string[] | null = null) =>
      (await listMemberReport(crm, menu.merchantId, filters(input), { scope, pageSize: 100 })).items.map((r) => r.id).sort();
    expect(await ids({ tierId: gold })).toEqual([rani]);
    // Another merchant's tier id finds nobody here.
    expect(await ids({ tierId: otherGold })).toEqual([]);
    // Rani also ordered at Blok M, but joined at Tebet.
    expect(await ids({ storeId: menu.storeIds[0] })).toEqual([rani, sari].sort());
    expect(await ids({ storeId: menu.storeIds[1] })).toEqual([dimas]);
    expect(await ids({ storeId: other.storeIds[0] })).toEqual([]);
    expect(await ids({ joinedFrom: "2026-03-05", joinedTo: "2026-03-22" })).toEqual([dimas, sari].sort());
    expect(await ids({ joinedTo: "2026-03-02" })).toEqual([rani]);
    const balances = await listMemberReport(crm, menu.merchantId, filters(), { scope: null });
    const raniPoints = balances.items.find((r) => r.id === rani)!.pointsBalance;
    expect(await ids({ pointsMin: raniPoints })).toEqual([rani]);
    expect(await ids({ pointsMax: 0 })).toEqual([dimas]);
    expect(await ids({ spendMin: 100_000, spendMax: 110_000 })).toEqual([sari]);
    expect(await ids({ search: "0812-1111-0001" })).toEqual([rani]);
    expect(await ids({ search: "dimas.wij" })).toEqual([dimas]);
    expect(await ids({ search: "lestari" })).toEqual([sari]);
    // Staff of Blok M see members who ordered there: Rani and Dimas, not Sari.
    expect(await ids({}, [menu.storeIds[1]])).toEqual([rani, dimas].sort());
    expect(await ids({}, [])).toEqual([]);
  });

  it("sorts each column both ways and pages", async () => {
    const order = async (input: Partial<MemberFilters>) =>
      (await listMemberReport(crm, menu.merchantId, filters(input), { scope: null })).items.map((r) => r.id);
    expect(await order({ sort: "spend", dir: "desc" })).toEqual([rani, sari, dimas]);
    expect(await order({ sort: "spend", dir: "asc" })).toEqual([dimas, sari, rani]);
    expect(await order({ sort: "last_visit", dir: "desc" })).toEqual([sari, rani, dimas]);
    expect(await order({ sort: "joined", dir: "asc" })).toEqual([rani, dimas, sari]);
    expect((await order({ sort: "tier", dir: "desc" }))[0]).toBe(rani);
    const byName = await order({ sort: "name", dir: "desc" });
    expect(byName.indexOf(rani)).toBeLessThan(byName.indexOf(dimas));
    expect((await order({ sort: "visits", dir: "desc" }))[0]).toBe(rani);
    const second = await listMemberReport(crm, menu.merchantId, filters({ sort: "spend", dir: "desc" }), { scope: null, page: 2, pageSize: 1 });
    expect(second).toMatchObject({ total: 3, page: 2, pageSize: 1 });
    expect(second.items.map((r) => r.id)).toEqual([sari]);
  });

  it("sums points earned, redeemed, expired and adjusted in the period, for this merchant only", async () => {
    const earned = await crm
      .selectFrom("crm_point_transactions")
      .select((eb) => eb.fn.sum<string>("points").as("s"))
      .where("merchant_id", "=", menu.merchantId)
      .where("kind", "in", ["earn", "bonus"])
      .executeTakeFirstOrThrow();
    const dimasEarned = await crm
      .selectFrom("crm_point_lots")
      .select((eb) => eb.fn.sum<string>("points_earned").as("s"))
      .where("customer_id", "=", dimas)
      .executeTakeFirstOrThrow();
    const balances = await crm
      .selectFrom("crm_customers")
      .select((eb) => eb.fn.sum<string>("points_balance").as("s"))
      .where("merchant_id", "=", menu.merchantId)
      .executeTakeFirstOrThrow();
    const summary = await pointsSummary(crm, menu.merchantId, march(), null);
    expect(Number(dimasEarned.s)).toBeGreaterThan(0);
    expect(summary).toMatchObject({
      earned: Number(earned.s),
      redeemed: 25,
      expired: Number(dimasEarned.s),
      adjusted: 50,
      reversed: 3,
      outstanding: Number(balances.s),
      outstandingValue: Number(balances.s) * 100,
      membersWithPoints: 2,
    });
    // A period before anything happened has no movement, but the balance held now stays.
    expect(await pointsSummary(crm, menu.merchantId, march({ from: "2026-02-01", to: "2026-02-28" }), null)).toMatchObject({
      earned: 0,
      redeemed: 0,
      adjusted: 0,
      outstanding: Number(balances.s),
    });
    // One member, and staff of Blok M (Rani and Dimas, not Sari).
    const raniOnly = await pointsSummary(crm, menu.merchantId, march({ customerId: rani }), null);
    const raniPoints = (await listMemberReport(crm, menu.merchantId, filters({ search: "0812-1111-0001" }), { scope: null })).items[0].pointsBalance;
    expect(raniOnly).toMatchObject({ redeemed: 30, adjusted: 50, expired: 0, reversed: 0, outstanding: raniPoints, outstandingValue: raniPoints * 100, membersWithPoints: 1 });
    // The member filter holds inside a store scope too: Rani ordered at Blok M, Sari did not.
    expect(await pointsSummary(crm, menu.merchantId, march({ customerId: rani }), [menu.storeIds[1]])).toMatchObject({ outstanding: raniPoints, adjusted: 50 });
    expect(await pointsSummary(crm, menu.merchantId, march({ customerId: sari }), [menu.storeIds[1]])).toMatchObject({
      outstanding: 0,
      membersWithPoints: 0,
      earned: 0,
      redeemed: 0,
      reversed: 0,
    });
    const blokM = await pointsSummary(crm, menu.merchantId, march(), [menu.storeIds[1]]);
    const sariPoints = (await listMemberReport(crm, menu.merchantId, filters({ search: "lestari" }), { scope: null })).items[0].pointsBalance;
    expect(blokM.outstanding).toBe(Number(balances.s) - sariPoints);
  });

  it("counts in the summary exactly what the ledger lists, for every kind", async () => {
    const expected = {
      earn: { points: 22 + 9 + 8 + 10, transactions: 4 },
      bonus: { points: 15, transactions: 1 },
      restore: { points: 5, transactions: 1 },
      redeem: { points: -30, transactions: 1 },
      expire: { points: -8, transactions: 1 },
      adjust: { points: 50, transactions: 1 },
      reverse: { points: -3, transactions: 1 },
    };
    const all = await pointsSummary(crm, menu.merchantId, march(), null);
    expect(all.byKind).toEqual(expected);
    expect(all).toMatchObject({ earned: 64, redeemed: 25, expired: 8, adjusted: 50, reversed: 3 });
    for (const kind of LEDGER_KINDS) {
      const summary = await pointsSummary(crm, menu.merchantId, march({ kind }), null);
      const ledger = await listPointLedger(crm, menu.merchantId, march({ kind }), { scope: null, pageSize: 100 });
      expect(summary.byKind[kind], kind).toEqual(expected[kind]);
      expect({ points: ledger.items.reduce((sum, r) => sum + r.points, 0), transactions: ledger.total }, kind).toEqual(expected[kind]);
      for (const other of LEDGER_KINDS.filter((k) => k !== kind)) expect(summary.byKind[other], `${kind} hides ${other}`).toEqual({ points: 0, transactions: 0 });
    }
    // "Diberikan" follows the type filter: earn alone, or bonus alone.
    expect((await pointsSummary(crm, menu.merchantId, march({ kind: "earn" }), null)).earned).toBe(49);
    expect((await pointsSummary(crm, menu.merchantId, march({ kind: "bonus" }), null)).earned).toBe(15);
    expect((await pointsSummary(crm, menu.merchantId, march({ kind: "expire" }), null))).toMatchObject({ expired: 8, earned: 0, redeemed: 0 });
    // Only points given back in the period: "Ditukar" stays at 0, as the CRM overview counts it, while
    // the per-kind total keeps the 5 points the ledger lists.
    const restoreOnly = await pointsSummary(crm, menu.merchantId, march({ kind: "restore" }), null);
    expect(restoreOnly.redeemed).toBe(0);
    expect(restoreOnly.byKind.restore).toEqual({ points: 5, transactions: 1 });
    // Type and member together.
    const sariReverse = await pointsSummary(crm, menu.merchantId, march({ kind: "reverse", customerId: sari }), null);
    expect(sariReverse.byKind.reverse).toEqual({ points: -3, transactions: 1 });
    expect((await pointsSummary(crm, menu.merchantId, march({ kind: "reverse", customerId: rani }), null)).byKind.reverse).toEqual({ points: 0, transactions: 0 });
  });

  it("reads the summary without writing a programme row for a merchant that has none", async () => {
    const fresh = await seedMerchant(db, "tanpa-program");
    const summary = await pointsSummary(crm, fresh.merchantId, march(), null);
    expect(summary).toMatchObject({ outstanding: 0, outstandingValue: null, membersWithPoints: 0, earned: 0 });
    expect(await listMemberReport(crm, fresh.merchantId, filters(), { scope: null })).toMatchObject({ total: 0, items: [] });
    // The CRM overview reads the same way, so both pages say the programme is not set up yet.
    const overview = await crmOverview(crm, fresh.merchantId, at(-1), at(30));
    expect(overview.points).toMatchObject({ outstanding: 0, outstandingValue: null });
    expect(await readProgram(crm, fresh.merchantId)).toBeNull();
    expect(await crm.selectFrom("crm_programs").select("merchant_id").where("merchant_id", "=", fresh.merchantId).execute()).toEqual([]);
    expect(await crm.selectFrom("crm_tiers").select("id").where("merchant_id", "=", fresh.merchantId).execute()).toEqual([]);
  });

  it("shows the defaults the programme row will get, matching the table's column defaults", async () => {
    const merchantId = randomUUID();
    await crm.insertInto("crm_programs").values({ merchant_id: merchantId }).execute();
    expect(await readProgram(crm, merchantId)).toEqual({ merchantId, ...DEFAULT_PROGRAM });
  });

  it("caps both exports at the same row count", () => {
    expect(exportIsCapped(REPORT_EXPORT_LIMIT)).toBe(false);
    expect(exportIsCapped(REPORT_EXPORT_LIMIT + 1)).toBe(true);
  });

  it("lists the ledger by period, type and member, newest first", async () => {
    const all = await listPointLedger(crm, menu.merchantId, march(), { scope: null, pageSize: 100 });
    expect(all.items.every((r) => [rani, dimas, sari].includes(r.customerId))).toBe(true);
    expect(all.items.map((r) => r.createdAt.getTime())).toEqual([...all.items.map((r) => r.createdAt.getTime())].sort((a, b) => b - a));
    expect(all.items[0]).toMatchObject({ customerId: dimas, kind: "expire" });

    const adjustments = await listPointLedger(crm, menu.merchantId, march({ kind: "adjust" }), { scope: null });
    expect(adjustments.total).toBe(1);
    expect(adjustments.items[0]).toMatchObject({ customerId: rani, points: 50, note: "Kompensasi pesanan telat", orderNo: null });

    const earn = await listPointLedger(crm, menu.merchantId, march({ kind: "earn", search: "0812-1111-0001" }), { scope: null });
    expect(earn.total).toBe(2);
    expect(earn.items.map((r) => r.storeId)).toEqual([menu.storeIds[1], menu.storeIds[0]]);
    expect(earn.items.every((r) => r.orderNo?.startsWith("T-"))).toBe(true);

    expect((await listPointLedger(crm, menu.merchantId, march({ customerId: sari }), { scope: null })).total).toBe(4);
    // Another merchant's member id, or a member outside the staff member's stores, shows nothing.
    expect((await listPointLedger(crm, menu.merchantId, march({ customerId: otherRani }), { scope: null })).total).toBe(0);
    expect((await listPointLedger(crm, menu.merchantId, march({ customerId: sari }), { scope: [menu.storeIds[1]] })).total).toBe(0);
    expect((await listPointLedger(crm, menu.merchantId, march({ from: "2026-03-25", to: "2026-03-31" }), { scope: null })).items.map((r) => r.kind)).toEqual([
      "expire",
      "reverse",
    ]);
  });

  it("exports the member report with the same filters, masked unless full contact is allowed", async () => {
    const masked = await memberReportCsv(crm, menu.merchantId, filters({ sort: "spend", dir: "desc" }), { scope: null, fullContact: false, storeName });
    expect(masked.rows).toBe(3);
    const lines = masked.csv.split("\r\n");
    expect(lines[0]).toBe(`${CSV_BOM}Nama,Kontak,Level,Poin,Total belanja (Rp),Kunjungan,Terakhir datang,Bergabung,Cabang pertama`);
    expect(lines[1]).toMatch(/^Ran\*\*\*,0812\*\*\*\*0001,Gold,\d+,316000,2,2026-03-12 11:\d\d,2026-03-02 11:00,Tebet$/);
    expect(lines[2]).toMatch(/^'=Sa\*\*\*,0812\*\*\*\*0003,/);
    expect(lines[3]).toMatch(/^Dim\*\*\*,d\*\*\*@example\.com,/);
    for (const fullName of ["Rani Putri", "Dimas Wijaya", "Lestari", "Putri", "Wijaya"]) expect(masked.csv).not.toContain(fullName);
    expect(masked.csv).not.toContain("0812-1111-0001");
    expect(masked.csv).not.toContain("dimas.wijaya@");
    expect(lines.at(-1)).toBe("");

    const full = await memberReportCsv(crm, menu.merchantId, filters({ storeId: menu.storeIds[1] }), { scope: null, fullContact: true, storeName });
    expect(full.rows).toBe(1);
    expect(full.csv).toContain("Dimas Wijaya,dimas.wijaya@example.com,");
    expect(full.csv).not.toContain("Rani");
    const everyone = await memberReportCsv(crm, menu.merchantId, filters({ sort: "spend", dir: "desc" }), { scope: null, fullContact: true, storeName });
    expect(everyone.csv.split("\r\n").slice(1, 4).map((line) => line.split(",")[0])).toEqual(["Rani Putri", "\"'=Sari \"\"Kopi\"\"", "Dimas Wijaya"]);

    // The columns follow the programme's mode through the helper the export route uses (QA and Hermes on #604):
    // a stamp card has no Level column and no tier name, and its balance reads Stempel; points keep Level.
    const byMode = (mode: string) => memberReportCsv(crm, menu.merchantId, filters({ sort: "spend", dir: "desc" }), { scope: null, fullContact: false, storeName, ...loyaltyExportColumns(mode) });
    const stamps = (await byMode("stamps")).csv.split("\r\n");
    expect(stamps[0]).toBe(`${CSV_BOM}Nama,Kontak,Stempel,Total belanja (Rp),Kunjungan,Terakhir datang,Bergabung,Cabang pertama`);
    expect(stamps[1]).toMatch(/^Ran\*\*\*,0812\*\*\*\*0001,\d+,316000,2,2026-03-12 11:\d\d,2026-03-02 11:00,Tebet$/);
    expect(stamps.slice(1, 4).map((line) => line.split(",").length)).toEqual([8, 8, 8]);
    const points = (await byMode("points")).csv.split("\r\n");
    expect(points[0]).toBe(`${CSV_BOM}Nama,Kontak,Level,Poin,Total belanja (Rp),Kunjungan,Terakhir datang,Bergabung,Cabang pertama`);
    expect(points[1]).toMatch(/^Ran\*\*\*,0812\*\*\*\*0001,Gold,\d+,316000,2,/);
    expect(points.slice(1, 4).map((line) => line.split(",").length)).toEqual([9, 9, 9]);

    const scoped = await memberReportCsv(crm, menu.merchantId, filters(), { scope: [menu.storeIds[1]], fullContact: false, storeName });
    expect(scoped.rows).toBe(2);
    expect(scoped.csv).not.toContain("Sari");
  });

  it("exports the point ledger with labels and signed points", async () => {
    const { csv, rows } = await pointLedgerCsv(crm, menu.merchantId, march({ customerId: rani }), { scope: null, fullContact: false, storeName });
    expect(rows).toBe(4);
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe(`${CSV_BOM}Waktu,Nama,Kontak,Jenis,Poin,No. pesanan,Cabang,Catatan`);
    expect(lines[1]).toBe("2026-03-17 11:00,Ran***,0812****0001,Ditukar,-30,,,");
    expect(lines[2]).toBe("2026-03-14 11:00,Ran***,0812****0001,Penyesuaian staf,50,,,Kompensasi pesanan telat");
    expect(lines[3]).toMatch(/^2026-03-12 11:00,Ran\*\*\*,0812\*\*\*\*0001,Dapat dari pesanan,\d+,T-\d+,Blok M,$/);
    expect(csv).not.toContain("Rani Putri");
    const full = await pointLedgerCsv(crm, menu.merchantId, march({ customerId: rani }), { scope: null, fullContact: true, storeName });
    expect(full.csv.split("\r\n")[1]).toBe("2026-03-17 11:00,Rani Putri,0812-1111-0001,Ditukar,-30,,,");
    expect(csv).not.toContain("Merchant lain");

    // A stamp card's ledger names its balance column Stempel, through the same helper as the route.
    const stampLedger = await pointLedgerCsv(crm, menu.merchantId, march({ customerId: rani }), { scope: null, fullContact: false, storeName, ...loyaltyExportColumns("stamps") });
    expect(stampLedger.csv.split("\r\n")[0]).toBe(`${CSV_BOM}Waktu,Nama,Kontak,Jenis,Stempel,No. pesanan,Cabang,Catatan`);
    // And names an earn in stamps (Hermes on #604); the kinds without a unit read the same in both modes.
    const stampLines = stampLedger.csv.split("\r\n");
    expect(stampLines[3]).toMatch(/^2026-03-12 11:00,Ran\*\*\*,0812\*\*\*\*0001,Dapat stempel dari pesanan,\d+,T-\d+,Blok M,$/);
    expect(stampLines[1]).toBe("2026-03-17 11:00,Ran***,0812****0001,Ditukar,-30,,,");
  });
});

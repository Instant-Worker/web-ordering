/**
 * Every place that shows a stamp balance counts the same live, unexpired stamps (#601 follow-up).
 *
 * Daftar pelanggan showed live stamps while the member report, its CSV and "Stempel beredar" read the
 * cached `points_balance`, which still counts a stamp past its date until the nightly sweep closes it.
 * One customer could then hold 2 stamps on one screen and 5 on the next. Each row below sets the cached
 * balance and the lots apart, and every reader must agree with `liveStampCounts` in stamp mode and keep
 * the cached balance in points mode.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer } from "@/server/crm/customers";
import { ensureProgram } from "@/server/crm/program";
import { liveStampCounts } from "@/server/crm/stamps";
import { listMemberReport, loyaltyExportColumns, memberReportCsv, parseMemberFilters, parsePointsFilters, pointsSummary } from "@/server/crm/member-report";
import { crmOverview } from "@/server/crm/reports";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

const NOW = new Date("2026-10-21T03:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

describe.skipIf(!testDatabaseUrl)("one live stamp count on every screen and file", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  const ids: Record<string, string> = {};

  const lot = async (customerId: string, points: number, expiresAt: Date) => {
    const earn = await crm
      .insertInto("crm_point_transactions")
      .values({ id: randomUUID(), merchant_id: menu.merchantId, customer_id: customerId, kind: "earn", points, idempotency_key: `earn:${randomUUID()}` } as never)
      .returning("id")
      .executeTakeFirstOrThrow();
    await crm
      .insertInto("crm_point_lots")
      .values({ id: randomUUID(), merchant_id: menu.merchantId, customer_id: customerId, earn_transaction_id: earn.id, points_earned: points, points_remaining: points, expires_at: expiresAt } as never)
      .execute();
  };
  const setMode = (mode: "points" | "stamps") => crm.updateTable("crm_programs").set({ mode }).where("merchant_id", "=", menu.merchantId).execute();

  // name: [cached balance, lots as [stamps, days to expiry]]
  const members: Record<string, [number, [number, number][]]> = {
    Basi: [3, [[3, -5]]], // all past their date, not yet swept: 0 live
    Segar: [2, [[2, 10]]], // 2 live
    Campur: [4, [[3, -1], [1, 20]]], // 1 live
  };

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro-stempel-hidup");
    await ensureProgram(crm, menu.merchantId);
    let n = 0;
    for (const [name, [cached, lots]] of Object.entries(members)) {
      const id = (await identifyCustomer(crm, menu.merchantId, { phone: `+62812345600${++n}` }, NOW))!.customerId;
      ids[name] = id;
      await crm.updateTable("crm_customers").set({ full_name: name, points_balance: cached }).where("id", "=", id).execute();
      for (const [stamps, d] of lots) await lot(id, stamps, days(d));
    }
  });

  afterAll(async () => {
    await setMode("points").catch(() => undefined);
    await db?.destroy();
  });

  const rows = [
    { mode: "stamps" as const, valued: false, balance: { Basi: 0, Segar: 2, Campur: 1 }, order: ["Segar", "Campur", "Basi"], atLeastOne: ["Segar", "Campur"] },
    // Reverse case: points keep the cached balance, as Daftar pelanggan does in points mode.
    { mode: "points" as const, valued: true, balance: { Basi: 3, Segar: 2, Campur: 4 }, order: ["Campur", "Basi", "Segar"], atLeastOne: ["Campur", "Basi", "Segar"] },
  ];

  for (const row of rows) {
    it(`reads ${row.mode === "stamps" ? "live stamps" : "the cached points balance"} in the report, its sort and range, the CSV and the totals`, async () => {
      await setMode(row.mode);
      const nameOf = Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name]));
      if (row.mode === "stamps") {
        // The yardstick is Daftar pelanggan's own count.
        const live = await liveStampCounts(crm, menu.merchantId, Object.values(ids), NOW);
        expect(Object.fromEntries([...live].map(([id, n]) => [nameOf[id], n]))).toEqual(row.balance);
      }
      const filters = (params: Record<string, string>) => ({ ...parseMemberFilters(params, row.mode), now: NOW });

      // The report's column, sorted by it.
      const report = await listMemberReport(crm, menu.merchantId, filters({ sort: "points", dir: "desc" }), { scope: null, pageSize: 100 });
      expect(Object.fromEntries(report.items.map((m) => [m.name, m.pointsBalance]))).toEqual(row.balance);
      expect(report.items.map((m) => m.name)).toEqual(row.order);

      // The min/max range filters on the same number.
      const atLeastOne = await listMemberReport(crm, menu.merchantId, filters({ points_min: "1", sort: "points", dir: "desc" }), { scope: null, pageSize: 100 });
      expect(atLeastOne.items.map((m) => m.name)).toEqual(row.atLeastOne);

      // The CSV a merchant downloads: the balance column under the mode's own title.
      const columns = loyaltyExportColumns(row.mode);
      const { csv } = await memberReportCsv(crm, menu.merchantId, filters({ sort: "points", dir: "desc" }), { scope: null, fullContact: true, storeName: () => "", ...columns });
      const [header, ...lines] = csv.replace(/^﻿/, "").trim().split(/\r?\n/).map((l) => l.split(","));
      const col = header.indexOf(columns.unitTitle);
      expect(col).toBeGreaterThan(0);
      expect(Object.fromEntries(lines.map((l) => [l[0], Number(l[col])]))).toEqual(row.balance);

      // "Stempel beredar" / outstanding points on Riwayat, and the CRM home's outstanding figure.
      const total = Object.values(row.balance).reduce((a, b) => a + b, 0);
      const summary = await pointsSummary(crm, menu.merchantId, parsePointsFilters({}, NOW), null, NOW);
      expect(summary.outstanding).toBe(total);
      expect(summary.membersWithPoints).toBe(row.atLeastOne.length);
      const overview = await crmOverview(crm, menu.merchantId, days(-30), NOW);
      expect(overview.points.outstanding).toBe(total);
      // A stamp has no rupiah value; points are worth the programme's point value (Hermes on #609).
      const pointValue = (await crm.selectFrom("crm_programs").select("point_value").where("merchant_id", "=", menu.merchantId).executeTakeFirstOrThrow()).point_value;
      expect(overview.points.outstandingValue).toBe(row.valued ? total * Number(pointValue) : null);
      expect(summary.outstandingValue).toBe(row.valued ? total * Number(pointValue) : null);
    });
  }
});

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { levelsLine, monthCards, monthHeading } from "@/app/admin/(app)/m/[merchant]/crm/_ui/format";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { comparablePeriods, monthNumbers, type MonthFigures, type MonthNumbers } from "@/server/crm/month-summary";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const now = new Date("2026-10-19T05:00:00Z");

const figures = (over: Partial<MonthFigures> = {}): MonthFigures => ({
  newMembers: 0,
  buyers: 0,
  returning: 0,
  memberRevenue: 0,
  pointsValue: null,
  ...over,
});

describe("Ringkasan month numbers, pure (#400 unit 9)", () => {
  it("names the dates each change compares with, even on the first of the month", () => {
    const first = comparablePeriods(new Date("2026-10-01T03:00:00Z"));
    expect(monthHeading(first)).toBe("1 Oktober, dibanding 1 September");
    const cards = monthCards({ periods: first, current: figures({ newMembers: 1 }), previous: figures() });
    expect(cards[0].change).toBe("+1 dibanding 1 September");
  });

  it("compares this month so far with the same days of last month, in Jakarta time", () => {
    const p = comparablePeriods(now);
    expect(p.current.from.toISOString()).toBe("2026-09-30T17:00:00.000Z");
    expect(p.previous.from.toISOString()).toBe("2026-08-31T17:00:00.000Z");
    // 18 days and 12 hours into October: the same into September.
    expect(p.previous.to.getTime() - p.previous.from.getTime()).toBe(p.current.to.getTime() - p.current.from.getTime());
    // On 31 March, February ends first: the comparison stops at the end of February.
    const march = comparablePeriods(new Date("2026-03-31T10:00:00Z"));
    expect(march.previous.to.toISOString()).toBe(march.current.from.toISOString());
    expect(monthHeading(march)).toBe("1–31 Maret, dibanding 1–28 Februari");
    expect(monthHeading(p)).toBe("1–19 Oktober, dibanding 1–19 September");
  });

  it("gives each number a change against last month and one sentence", () => {
    const numbers: MonthNumbers = {
      periods: comparablePeriods(now),
      current: figures({ newMembers: 46, buyers: 100, returning: 31, memberRevenue: 5_000_000, pointsValue: 320_000 }),
      previous: figures({ newMembers: 34, buyers: 100, returning: 34, memberRevenue: 5_000_000, pointsValue: 300_000 }),
    };
    const cards = monthCards(numbers);
    expect(cards.map((c) => [c.key, c.change, c.tone])).toEqual([
      ["new", "+12 dibanding 1–19 September", "good"],
      ["returning", "−3% dibanding 1–19 September", "warn"],
      ["revenue", "sama dengan 1–19 September", ""],
      ["points", "+Rp20.000 dibanding 1–19 September", ""],
    ]);
    expect(cards[1].value).toBeCloseTo(0.31);
    expect(cards[1].sentence).toBe("31 dari 100 pelanggan yang memesan bulan ini sudah pernah datang sebelumnya.");
    expect(cards.every((c) => c.sentence.length > 0)).toBe(true);
  });

  it("leaves out poin beredar for a stamp card, which has no rupiah value (#588)", () => {
    const numbers: MonthNumbers = {
      periods: comparablePeriods(now),
      current: figures({ newMembers: 1, pointsValue: 320_000 }),
      previous: figures({ pointsValue: 300_000 }),
    };
    expect(monthCards(numbers, "stamps").map((c) => c.key)).toEqual(["new", "returning", "revenue"]);
    expect(monthCards(numbers, "points").map((c) => c.key)).toContain("points");
  });

  it("asks for phone numbers when fewer register, and leaves points out before a programme", () => {
    const cards = monthCards({ periods: comparablePeriods(now), current: figures({ newMembers: 2 }), previous: figures({ newMembers: 5 }) });
    expect(cards.map((c) => c.key)).toEqual(["new", "returning", "revenue"]);
    expect(cards[0].sentence).toMatch(/nomor HP/);
    expect(cards[1].sentence).toBe("Belum ada pelanggan terdaftar yang memesan bulan ini.");
  });

  it("lists the levels above the first one", () => {
    expect(
      levelsLine([
        { name: "Member", members: 400 },
        { name: "Silver", members: 120 },
        { name: "Gold", members: 30 },
      ]),
    ).toBe("Level pelanggan: Silver 120 · Gold 30");
    expect(levelsLine([{ name: "Member", members: 400 }])).toBeNull();
  });
});

describe.skipIf(!testDatabaseUrl)("Ringkasan month numbers against PostgreSQL (#400 unit 9)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const order = (menu: Menu, phone: string, at: string, storeIndex = 0) =>
    applyOrderSnapshot(c, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: new Date(at), storeIndex }), new Date(at), { rewardOnSale: ALWAYS_ON_SALE });

  it("counts new and returning customers and their spend per period, per merchant and store scope", async () => {
    const menu = await seedMerchant(db, "bulan-a");
    const other = await seedMerchant(db, "bulan-b");
    // September (1-19): two new customers, one of them twice.
    await order(menu, "081394000001", "2026-09-03T05:00:00Z");
    await order(menu, "081394000001", "2026-09-10T05:00:00Z");
    await order(menu, "081394000002", "2026-09-12T05:00:00Z");
    // After 19 September: outside the comparison.
    await order(menu, "081394000003", "2026-09-25T05:00:00Z");
    // October: customer 1 comes back, customer 4 is new at Blok M.
    await order(menu, "081394000001", "2026-10-05T05:00:00Z");
    await order(menu, "081394000004", "2026-10-06T05:00:00Z", 1);
    await order(other, "081394000001", "2026-10-05T05:00:00Z");

    const all = await monthNumbers(c, menu.merchantId, now);
    expect(all.previous).toMatchObject({ newMembers: 2, buyers: 2, returning: 1 });
    expect(all.current).toMatchObject({ newMembers: 1, buyers: 2, returning: 1 });
    expect(all.current.memberRevenue).toBeGreaterThan(0);
    expect(all.current.pointsValue).toBeNull();

    const tebet = await monthNumbers(c, menu.merchantId, now, [menu.storeIds[0]]);
    expect(tebet.current).toMatchObject({ newMembers: 0, buyers: 1, returning: 1 });
  });
});

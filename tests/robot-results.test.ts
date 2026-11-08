import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { MIN_ORDERS_PER_ARM, decide, tCritical95, welchLift } = await import("@/server/robot/results-stats");
const { loadResults } = await import("@/server/robot/results");

/* The Hasil report of Kak Servi (ROB-06b, ADR-107). The database part runs only with TEST_DATABASE_URL=postgres://... npm test */
const figures = (n: number, mean: number, sd: number, sessions = n * 4, orders = n * 2) => ({ n, mean, variance: sd * sd, sessions, orders });

describe("the interval", () => {
  it("matches Student's t at known degrees of freedom", () => {
    expect(tCritical95(10)).toBeCloseTo(2.228, 2);
    expect(tCritical95(30)).toBeCloseTo(2.042, 3);
    expect(tCritical95(1_000_000)).toBeCloseTo(1.96, 3);
  });

  it("gives Welch's interval for a known example", () => {
    // 100 orders each, sd 20,000, means 50,000 and 55,000: se = 2,828.4, df near 198, t near 1.972, margin near 5,578.
    const lift = welchLift(figures(100, 50_000, 20_000), figures(100, 55_000, 20_000))!;
    expect(lift.diff).toBe(5_000);
    expect(lift.low).toBeGreaterThan(-600);
    expect(lift.low).toBeLessThan(-550);
    expect(lift.high).toBeGreaterThan(10_550);
    expect(lift.high).toBeLessThan(10_600);
  });

  it("weighs the smaller arm more heavily and needs two orders on each side", () => {
    const wide = welchLift(figures(500, 50_000, 20_000), figures(20, 55_000, 20_000))!;
    const narrow = welchLift(figures(500, 50_000, 20_000), figures(500, 55_000, 20_000))!;
    expect(wide.high - wide.low).toBeGreaterThan((narrow.high - narrow.low) * 3);
    expect(welchLift(figures(1, 50_000, 0), figures(100, 55_000, 20_000))).toBeNull();
  });

  it("is a point when nothing varies", () => {
    expect(welchLift(figures(10, 40_000, 0), figures(10, 45_000, 0))).toEqual({ diff: 5_000, low: 5_000, high: 5_000 });
  });
});

describe("rule R3", () => {
  const n = MIN_ORDERS_PER_ARM;
  const control = figures(n, 50_000, 20_000, 1_000, 500);

  it("says there is not enough data under the minimum sample, even for a big lift", () => {
    const verdict = decide(control, figures(n - 1, 90_000, 20_000, 1_000, 500));
    expect(verdict.kind).toBe("insufficient");
    expect(verdict.sentence).toMatch(/^Belum cukup data/);
    expect(decide(figures(0, 0, 0, 0, 0), figures(0, 0, 0, 0, 0)).kind).toBe("insufficient");
  });

  it("proves a lift whose lower bound is above zero", () => {
    const verdict = decide(control, figures(n, 58_000, 20_000, 1_000, 500));
    expect(verdict.kind).toBe("proven");
    expect(verdict.sentence).toMatch(/^Terbukti/);
  });

  it("does not prove a lift whose interval holds zero", () => {
    const verdict = decide(control, figures(n, 51_000, 20_000, 1_000, 500));
    expect(verdict.kind).toBe("not_proven");
    expect(verdict.sentence).toMatch(/^Tidak terbukti/);
  });

  it("does not prove a lift when orders per session fall more than two points", () => {
    const verdict = decide(control, figures(n, 58_000, 20_000, 1_000, 470));
    expect(verdict.kind).toBe("not_proven");
    expect(verdict.sentence).toMatch(/poin/);
    expect(decide(control, figures(n, 58_000, 20_000, 1_000, 480)).kind).toBe("proven");
  });
});

describe.skipIf(!testDatabaseUrl)("the report against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const now = new Date("2026-11-07T03:00:00Z");
  const days = (n: number) => new Date(now.getTime() - n * 86_400_000);
  let orderNo = 0;
  const hash = () => randomUUID().replaceAll("-", "").repeat(2);

  const session = async (m: Menu, arm: "control" | "core" | "full", at = days(1)) =>
    (await db.insertInto("robot_arm_assignment").values({ merchant_id: m.merchantId, channel: "web", subject_hash: hash(), arm, assigned_at: at }).returning("id").executeTakeFirstOrThrow()).id;
  const order = (m: Menu, arm: "control" | "core" | "full", total: number, extra: { status?: string; payment?: string; test?: boolean; at?: Date; assignment?: string; via?: boolean } = {}) =>
    db
      .insertInto("orders")
      .values({
        merchant_id: m.merchantId,
        store_id: m.storeIds[0]!,
        channel: "takeaway",
        order_no: `R-${++orderNo}`,
        business_date: "2026-11-06",
        rounding_mode: "none",
        status: extra.status ?? "placed",
        payment_status: extra.payment ?? "paid",
        grand_total: total,
        robot_arm: arm,
        robot_assignment_id: extra.assignment ?? null,
        is_test: extra.test ?? false,
        via_robot: extra.via ?? false,
        test_expires_at: extra.test ? days(-1) : null,
        placed_at: extra.at ?? days(1),
      })
      .execute();
  const offer = async (m: Menu, arm: "core" | "full", way: string, events: ("accepted" | "declined" | "not_fit")[], at = days(1)) => {
    const offerId = randomUUID();
    const subject = hash();
    for (const event of ["shown", ...events] as const) {
      await db
        .insertInto("robot_offer_log")
        .values({ offer_id: offerId, merchant_id: m.merchantId, store_id: m.storeIds[0]!, way, dish_id: randomUUID(), channel: "web", subject_hash: subject, event, price_rupiah: 15_000, arm, created_at: at })
        .execute();
    }
  };

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "results-a");
    b = await seedMerchant(db, "results-b");
    await Promise.all([session(a, "control"), session(a, "control"), session(a, "core"), session(a, "full"), session(a, "control", days(20))]);
    await order(a, "control", 10_000);
    await order(a, "control", 20_000);
    await order(a, "core", 30_000);
    await order(a, "core", 99_999, { test: true });
    await order(a, "core", 77_000, { status: "cancelled" });
    await order(a, "core", 55_000, { payment: "unpaid" });
    await order(a, "core", 66_000, { status: "pending_payment", payment: "unpaid" });
    await order(a, "full", 40_000, { at: days(20) });
    await order(b, "control", 500_000);
    await session(b, "control");
    await offer(a, "core", "complement", ["accepted"]);
    await offer(a, "core", "together", ["declined"]);
    await offer(a, "full", "complement", ["not_fit"]);
    await offer(a, "full", "complement", [], days(20));
    await offer(b, "full", "complement", ["accepted"]);
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("counts a merchant's own sessions and paid orders in the period, without test or other merchants' orders", async () => {
    const r = await loadResults(db, a.merchantId, 7, now);
    expect([r.arms.control.sessions, r.arms.core.sessions, r.arms.full.sessions]).toEqual([2, 1, 1]);
    expect(r.arms.control).toMatchObject({ n: 2, orders: 2, cancelled: 0 });
    expect(Math.round(r.arms.control.mean)).toBe(15_000);
    expect(Math.round(r.arms.control.variance)).toBe(50_000_000);
    // core: the paid 30,000, the unpaid 55,000 and the cancelled 77,000 are placed; the test and the pending-payment order are not.
    expect(r.arms.core).toMatchObject({ n: 1, orders: 3, cancelled: 1, mean: 30_000 });
    expect(r.arms.full).toMatchObject({ n: 0, orders: 0 });
    expect(r.verdicts.core.kind).toBe("insufficient");
  });

  it("counts orders made through the chat in the period, for this merchant only, without test, cancelled or pending ones (ROB-10)", async () => {
    const m = await seedMerchant(db, "results-via");
    const other = await seedMerchant(db, "results-via-other");
    await order(m, "control", 10_000, { via: true });
    await order(m, "core", 12_000, { via: true, payment: "unpaid" });
    await order(m, "full", 14_000, { via: true, at: days(20) });
    await order(m, "core", 16_000, { via: true, test: true });
    await order(m, "core", 18_000, { via: true, status: "cancelled" });
    await order(m, "core", 20_000, { via: true, status: "pending_payment", payment: "unpaid" });
    await order(m, "core", 22_000);
    await order(other, "core", 24_000, { via: true });
    expect((await loadResults(db, m.merchantId, 7, now)).viaChat).toBe(2);
    expect((await loadResults(db, m.merchantId, 30, now)).viaChat).toBe(3);
    expect((await loadResults(db, other.merchantId, 7, now)).viaChat).toBe(1);
  });

  it("reaches back as far as the period says", async () => {
    const r = await loadResults(db, a.merchantId, 30, now);
    expect(r.arms.control.sessions).toBe(3);
    expect(r.arms.full).toMatchObject({ orders: 1, n: 1, mean: 40_000 });
  });

  it("counts offers shown, accepted, declined and not fitting per way and arm", async () => {
    const r = await loadResults(db, a.merchantId, 7, now);
    expect(r.ways).toEqual([
      { way: "complement", shown: 2, accepted: 1, declined: 0, notFit: 1 },
      { way: "together", shown: 1, accepted: 0, declined: 1, notFit: 0 },
    ]);
    expect(r.shownByArm).toEqual({ core: { shown: 2, declined: 1, notFit: 0 }, full: { shown: 1, declined: 0, notFit: 1 } });
  });

  it("counts a guest assigned before the window who orders inside it, once, and from the first assignment for all", async () => {
    const m = await seedMerchant(db, "results-late");
    const early = await session(m, "control", days(20));
    const fresh = await session(m, "control", days(2));
    await order(m, "control", 10_000, { assignment: early, at: days(1) });
    await order(m, "control", 12_000, { assignment: early, at: days(2) });
    await order(m, "control", 14_000, { assignment: fresh, at: days(1) });
    const week = await loadResults(db, m.merchantId, 7, now);
    expect(week.arms.control).toMatchObject({ sessions: 2, orders: 3 });
    const month = await loadResults(db, m.merchantId, 30, now);
    expect(month.arms.control.sessions).toBe(2);
    const all = await loadResults(db, m.merchantId, "all", now);
    expect(all.since).toEqual(days(20));
    expect(all.arms.control).toMatchObject({ sessions: 2, orders: 3 });
    expect((await loadResults(db, (await seedMerchant(db, "results-none")).merchantId, "all", now)).since).toBeNull();
  });

  it("is empty for a merchant with nothing", async () => {
    const other = await seedMerchant(db, "results-empty");
    const r = await loadResults(db, other.merchantId, 7, now);
    expect(r.ways).toEqual([]);
    expect(r.arms.control).toMatchObject({ sessions: 0, orders: 0, n: 0 });
  });
});

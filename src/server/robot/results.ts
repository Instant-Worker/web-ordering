import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { Arm } from "./arms";
import type { OfferWay } from "./offers";
import { decide, welchLift, type ArmFigures, type Lift, type Verdict } from "./results-stats";

/**
 * The data of the Hasil report (ROB-06b, ADR-107), read only. Everything is scoped by `merchant_id`. Sessions come
 * from `robot_arm_assignment`: a guest counts once, when drawn inside the period or when ordering inside it (the
 * order carries `orders.robot_assignment_id`, migration 0155); orders come from `orders.robot_arm`. Test orders never count.
 * A paid order is `payment_status = 'paid'` and not cancelled or refunded; its value is the grand total the guest pays, in whole rupiah.
 *
 * Limit: an assignment has no branch, so the report covers the whole merchant; a branch filter would need a
 * `store_id` on `robot_arm_assignment` (a new migration).
 */

export const PERIODS = [7, 30] as const;
/** 7 or 30 days, or everything since the merchant's first assignment. */
export type Period = (typeof PERIODS)[number] | "all";
export const ARMS: readonly Arm[] = ["control", "core", "full"];

export interface ArmResult extends ArmFigures {
  arm: Arm;
  /** Orders cancelled or refunded out of `orders`. */
  cancelled: number;
}

export interface WayResult {
  way: OfferWay;
  shown: number;
  accepted: number;
  declined: number;
  notFit: number;
}

export interface Results {
  days: Period;
  /** Start of the window: the first assignment for "all", null when there is none yet. */
  since: Date | null;
  arms: Record<Arm, ArmResult>;
  /** Lift of core and full over control; null while an arm has under two paid orders. */
  lifts: Record<"core" | "full", Lift | null>;
  verdicts: Record<"core" | "full", Verdict>;
  ways: WayResult[];
  /** Offers shown, declined with "tidak" and marked "tidak pas", per arm that sees offers. */
  shownByArm: Record<"core" | "full", { shown: number; declined: number; notFit: number }>;
  /** Orders made through the chat in the window (ROB-10): not test, not cancelled or refunded; any arm, web and WhatsApp. */
  viaChat: number;
}

function emptyResults(days: Period): Results {
  const arms = { control: blank("control"), core: blank("core"), full: blank("full") };
  const none = { kind: "insufficient" as const, sentence: decide(arms.control, arms.core).sentence };
  return { days, since: null, arms, lifts: { core: null, full: null }, verdicts: { core: none, full: none }, ways: [], shownByArm: { core: { shown: 0, declined: 0, notFit: 0 }, full: { shown: 0, declined: 0, notFit: 0 } }, viaChat: 0 };
}

const blank = (arm: Arm): ArmResult => ({ arm, sessions: 0, orders: 0, cancelled: 0, n: 0, mean: 0, variance: 0 });

export async function loadResults(db: Kysely<DB>, merchantId: string, days: Period, now = new Date()): Promise<Results> {
  const first = days === "all" ? await db.selectFrom("robot_arm_assignment").select((eb) => eb.fn.min("assigned_at").as("first")).where("merchant_id", "=", merchantId).executeTakeFirst() : null;
  const since = days === "all" ? (first?.first ? new Date(first.first) : null) : new Date(now.getTime() - days * 86_400_000);
  if (!since) return emptyResults(days);
  const [sessions, orders, offers, chat] = await Promise.all([
    db
      .selectFrom("robot_arm_assignment")
      .select(["arm", (eb) => eb.fn.countAll<string>().as("sessions")])
      .where("merchant_id", "=", merchantId)
      // A guest is a session of the window when assigned in it or when an order in it came from the assignment, so a guest assigned earlier who orders now is not an order without a session.
      .where((eb) =>
        eb.or([
          eb("assigned_at", ">=", since),
          eb.exists(
            eb
              .selectFrom("orders as o")
              .select("o.id")
              .whereRef("o.robot_assignment_id", "=", "robot_arm_assignment.id")
              .where("o.merchant_id", "=", merchantId)
              .where("o.is_test", "=", false)
              .where("o.placed_at", ">=", since)
              .where("o.status", "not in", ["pending_payment", "expired"]),
          ),
        ]),
      )
      .groupBy("arm")
      .execute(),
    db
      .selectFrom("orders")
      .select([
        "robot_arm as arm",
        sql<string>`count(*)`.as("orders"),
        sql<string>`count(*) filter (where status in ('cancelled', 'refunded'))`.as("cancelled"),
        sql<string>`count(*) filter (where payment_status = 'paid' and status not in ('cancelled', 'refunded'))`.as("paid"),
        sql<string | null>`avg(grand_total::float8) filter (where payment_status = 'paid' and status not in ('cancelled', 'refunded'))`.as("mean"),
        sql<string | null>`var_samp(grand_total::float8) filter (where payment_status = 'paid' and status not in ('cancelled', 'refunded'))`.as("variance"),
      ])
      .where("merchant_id", "=", merchantId)
      .where("is_test", "=", false)
      .where("robot_arm", "is not", null)
      .where("placed_at", ">=", since)
      .where("status", "not in", ["pending_payment", "expired"])
      .groupBy("robot_arm")
      .execute(),
    db
      .selectFrom("robot_offer_log as s")
      .leftJoin("robot_offer_log as a", (join) => join.onRef("a.offer_id", "=", "s.offer_id").on("a.event", "=", "accepted"))
      .leftJoin("robot_offer_log as d", (join) => join.onRef("d.offer_id", "=", "s.offer_id").on("d.event", "=", "declined"))
      .leftJoin("robot_offer_log as n", (join) => join.onRef("n.offer_id", "=", "s.offer_id").on("n.event", "=", "not_fit"))
      .select(["s.way", "s.arm", sql<string>`count(*)`.as("shown"), sql<string>`count(a.id)`.as("accepted"), sql<string>`count(d.id)`.as("declined"), sql<string>`count(n.id)`.as("notFit")])
      .where("s.merchant_id", "=", merchantId)
      .where("s.event", "=", "shown")
      .where("s.created_at", ">=", since)
      .groupBy(["s.way", "s.arm"])
      .execute(),
    db
      .selectFrom("orders")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("merchant_id", "=", merchantId)
      .where("via_robot", "=", true)
      .where("is_test", "=", false)
      .where("placed_at", ">=", since)
      .where("status", "not in", ["pending_payment", "expired", "cancelled", "refunded"])
      .executeTakeFirst(),
  ]);

  const arms: Record<Arm, ArmResult> = { control: blank("control"), core: blank("core"), full: blank("full") };
  for (const row of sessions) arms[row.arm as Arm].sessions = Number(row.sessions);
  for (const row of orders) {
    arms[row.arm as Arm] = { ...arms[row.arm as Arm], orders: Number(row.orders), cancelled: Number(row.cancelled), n: Number(row.paid), mean: Number(row.mean ?? 0), variance: Number(row.variance ?? 0) };
  }

  const byWay = new Map<OfferWay, WayResult>();
  const shownByArm = { core: { shown: 0, declined: 0, notFit: 0 }, full: { shown: 0, declined: 0, notFit: 0 } };
  for (const row of offers) {
    const way = row.way as OfferWay;
    const total = byWay.get(way) ?? { way, shown: 0, accepted: 0, declined: 0, notFit: 0 };
    total.shown += Number(row.shown);
    total.accepted += Number(row.accepted);
    total.declined += Number(row.declined);
    total.notFit += Number(row.notFit);
    byWay.set(way, total);
    if (row.arm === "core" || row.arm === "full") {
      shownByArm[row.arm].shown += Number(row.shown);
      shownByArm[row.arm].declined += Number(row.declined);
      shownByArm[row.arm].notFit += Number(row.notFit);
    }
  }

  return {
    days,
    since,
    arms,
    lifts: { core: welchLift(arms.control, arms.core), full: welchLift(arms.control, arms.full) },
    verdicts: { core: decide(arms.control, arms.core), full: decide(arms.control, arms.full) },
    ways: [...byWay.values()].sort((x, y) => y.shown - x.shown),
    shownByArm,
    viaChat: Number(chat?.n ?? 0),
  };
}

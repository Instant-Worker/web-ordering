import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { OfferWay } from "./offers";

/**
 * The random split of Kak Servi's offers into three arms (ROB-06a, ADR-107). A guest subject (a web session, later a
 * WhatsApp number) is assigned once: control sees no offers and no button, core gets the supplementary ways (1, 2 and
 * 8: complement, together, context), full gets every way the merchant has on. The draw comes from the keyed hash of the
 * subject, so it is stable and needs no stored counter; the first draw is also written down, so a later change of the
 * weights moves nobody. The split has no effect while the offer level is off. Every query is scoped by `merchant_id`.
 */

export type Arm = "control" | "core" | "full";

/** Weights in percent; they add up to 100 (the database checks it). */
export interface ArmWeights {
  control: number;
  core: number;
  full: number;
}

/** What Studio offers: no split (everyone full, today's behaviour), the proof period (Nostro 50/50), and the standing control after it. */
export const SPLIT_PRESETS = {
  none: { control: 0, core: 0, full: 100 },
  proof: { control: 50, core: 25, full: 25 },
  steady: { control: 10, core: 45, full: 45 },
} as const satisfies Record<string, ArmWeights>;
export type SplitKey = keyof typeof SPLIT_PRESETS;

export const NO_SPLIT: ArmWeights = SPLIT_PRESETS.none;

/** The preset the weights match; weights outside every preset are "custom" (the split is still in force; Studio leaves the weights alone). */
export function splitKeyOf(weights: ArmWeights): SplitKey | "custom" {
  return (Object.keys(SPLIT_PRESETS) as SplitKey[]).find((key) => SPLIT_PRESETS[key].control === weights.control && SPLIT_PRESETS[key].core === weights.core) ?? "custom";
}

/** The ways the core arm may run: complement (1), together (2) and context (8). */
export const CORE_WAYS: readonly OfferWay[] = ["complement", "together", "context"];

/** Whether the split is in force: the merchant set one, and the offer level is not off. */
export function splitActive(level: string, weights: ArmWeights): boolean {
  return level !== "off" && weights.control + weights.core > 0;
}

/** The arm for a subject's keyed hash, from its first 12 hex digits in ten-thousandths. The same hash and weights always give the same arm. */
export function armFor(subjectHash: string, weights: ArmWeights): Arm {
  const bucket = Number.parseInt(subjectHash.slice(0, 12), 16) % 10_000;
  if (bucket < weights.control * 100) return "control";
  return bucket < (weights.control + weights.core) * 100 ? "core" : "full";
}

/** The ways an arm may run out of those the level and the merchant allow. Control runs none. */
export function waysForArm(arm: Arm, ways: ReadonlySet<OfferWay>): Set<OfferWay> {
  if (arm === "control") return new Set();
  return arm === "core" ? new Set([...ways].filter((way) => CORE_WAYS.includes(way))) : new Set(ways);
}

export interface Assignment {
  id: string;
  arm: Arm;
}

/** The subject's arm: the one written down before, or the draw, written now. Concurrent first calls end with one row. */
export async function assignArm(
  db: Kysely<DB>,
  input: { merchantId: string; channel: "web" | "wa"; subjectHash: string; weights: ArmWeights; now?: Date },
): Promise<Assignment> {
  const find = () =>
    db
      .selectFrom("robot_arm_assignment")
      .select(["id", "arm"])
      .where("merchant_id", "=", input.merchantId)
      .where("channel", "=", input.channel)
      .where("subject_hash", "=", input.subjectHash)
      .executeTakeFirst();
  const known = await find();
  if (known) return { id: known.id, arm: known.arm as Arm };
  await db
    .insertInto("robot_arm_assignment")
    .values({ merchant_id: input.merchantId, channel: input.channel, subject_hash: input.subjectHash, arm: armFor(input.subjectHash, input.weights), assigned_at: input.now ?? new Date() })
    .onConflict((oc) => oc.columns(["merchant_id", "channel", "subject_hash"]).doNothing())
    .execute();
  const row = await find();
  if (!row) throw new Error("arm assignment missing after insert");
  return { id: row.id, arm: row.arm as Arm };
}

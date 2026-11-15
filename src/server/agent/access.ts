import "server-only";
import { getDb } from "@/server/db/client";

/*
 * Who has the agent (ADR-120). Three things must hold:
 *  - the merchant has it in its plan: at least one active store is on Emas (`stores.plan`, set by a platform admin), or
 *    `AGENT_MERCHANT_SLUGS` (comma-separated, `*` for all) names the merchant, for QA and for a merchant given it before it is billed;
 *  - the platform admin has not switched it off for the merchant (`merchants.agent_admin_enabled`);
 *  - the merchant has not switched it off in Studio (`merchants.agent_studio_enabled`).
 * Both switches default to on, and either one off turns the agent off.
 */
export function agentOverride(slug: string, env: Record<string, string | undefined> = process.env): boolean {
  const list = (env.AGENT_MERCHANT_SLUGS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes("*") || list.includes(slug);
}

/** Why the agent is off, so Studio can say so; a merchant that does not exist is `not_in_plan`. */
export type AgentState = { enabled: true } | { enabled: false; reason: "admin_off" | "store_off" | "not_in_plan" };

/**
 * The switches in the order a person would fix them: the platform's first (only an admin can undo it), then the merchant's own,
 * then the plan. One query for the switches; a second only when the plan decides.
 */
export async function agentState(slug: string, env: Record<string, string | undefined> = process.env): Promise<AgentState> {
  const db = getDb();
  const merchant = await db
    .selectFrom("merchants as m")
    .select(["m.id", "m.agent_admin_enabled", "m.agent_studio_enabled"])
    .where("m.slug", "=", slug)
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  if (!merchant) return { enabled: false, reason: "not_in_plan" };
  if (!merchant.agent_admin_enabled) return { enabled: false, reason: "admin_off" };
  if (!merchant.agent_studio_enabled) return { enabled: false, reason: "store_off" };
  if (agentOverride(slug, env)) return { enabled: true };
  const emas = await db.selectFrom("stores as s").select("s.id").where("s.merchant_id", "=", merchant.id).where("s.plan", "=", "emas").where("s.is_active", "=", true).where("s.deleted_at", "is", null).limit(1).executeTakeFirst();
  return emas ? { enabled: true } : { enabled: false, reason: "not_in_plan" };
}

/** The switch every agent route and the Studio layout ask first. */
export async function agentEnabled(slug: string, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  return (await agentState(slug, env)).enabled;
}

import "server-only";
import { getDb } from "@/server/db/client";

/*
 * Who has the agent (ADR-120). The agent is part of the Emas plan: a merchant has it when at least one of its active
 * stores is on Emas (`stores.plan`, set by a platform admin). `AGENT_MERCHANT_SLUGS` (comma-separated, `*` for all) still
 * switches it on for named merchants regardless of plan, for QA and for a merchant that is given it before it is billed.
 */
export function agentOverride(slug: string, env: Record<string, string | undefined> = process.env): boolean {
  const list = (env.AGENT_MERCHANT_SLUGS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes("*") || list.includes(slug);
}

/** The switch every agent route and the Studio layout ask first. The environment list costs no query; the plan costs one. */
export async function agentEnabled(slug: string, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  if (agentOverride(slug, env)) return true;
  const row = await getDb()
    .selectFrom("stores as s")
    .innerJoin("merchants as m", "m.id", "s.merchant_id")
    .select("s.id")
    .where("m.slug", "=", slug)
    .where("m.deleted_at", "is", null)
    .where("s.plan", "=", "emas")
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .limit(1)
    .executeTakeFirst();
  return Boolean(row);
}

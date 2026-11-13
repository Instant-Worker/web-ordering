/*
 * Who has the agent. The agent is part of the Emas plan (ADR-116); the code has no plan model yet, so
 * the merchants that have it are listed in AGENT_MERCHANT_SLUGS (comma-separated, `*` for all).
 * shortcut: an environment list, upgrade to a per-merchant switch a platform admin sets in Servana Admin.
 */
export function agentEnabled(slug: string, env: Record<string, string | undefined> = process.env): boolean {
  const list = (env.AGENT_MERCHANT_SLUGS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes("*") || list.includes(slug);
}

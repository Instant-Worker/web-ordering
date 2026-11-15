import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";

/** The merchant's own switch for the agent (AGT-11), set in Studio. The platform's switch is separate and wins. */
export async function setStudioAgentSwitch(db: Kysely<DB>, actor: Actor, enabled: boolean, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const merchant = await trx.selectFrom("merchants").select(["id", "agent_studio_enabled"]).where("id", "=", actor.merchantId).where("deleted_at", "is", null).forUpdate().executeTakeFirst();
    if (!merchant || merchant.agent_studio_enabled === enabled) return;
    await trx.updateTable("merchants").set({ agent_studio_enabled: enabled, updated_at: now }).where("id", "=", actor.merchantId).execute();
    await audit(trx, actor, "merchants", actor.merchantId, { agent_studio_enabled: merchant.agent_studio_enabled }, { agent_studio_enabled: enabled });
  });
}

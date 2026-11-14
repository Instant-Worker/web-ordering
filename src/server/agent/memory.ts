import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * What an agent remembers of a member's conversation (ADR-116). Kept per merchant and per member, never across merchants: every
 * query names both. The answer is stored with its figures already replaced by "[angka]", so a figure is fetched again from a tool
 * each time. Rows older than 90 days go away on the next write; the member can list and delete everything.
 */

export const MEMORY_DAYS = 90;
/** Turns handed back to the model as context, and how far back they may reach. */
const CONTEXT_TURNS = 4;
const CONTEXT_HOURS = 12;
const LIST_LIMIT = 20;

export interface Remembered {
  id: string;
  persona: string;
  question: string;
  createdAt: Date;
}

export async function rememberTurn(db: Kysely<DB>, input: { merchantId: string; membershipId: string; persona: string; question: string; answer: string }, now = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.insertInto("agent_memory").values({ merchant_id: input.merchantId, membership_id: input.membershipId, persona: input.persona, question: input.question, answer: input.answer, created_at: now }).execute();
    await sql`DELETE FROM agent_memory WHERE merchant_id = ${input.merchantId} AND created_at < ${now}::timestamptz - make_interval(days => ${MEMORY_DAYS})`.execute(trx);
  });
}

/** The latest turns with this persona, oldest first, as chat messages. */
export async function recentTurns(db: Kysely<DB>, merchantId: string, membershipId: string, persona: string, now = new Date()): Promise<{ role: "user" | "assistant"; content: string }[]> {
  const rows = await db
    .selectFrom("agent_memory")
    .select(["question", "answer"])
    .where("merchant_id", "=", merchantId)
    .where("membership_id", "=", membershipId)
    .where("persona", "=", persona)
    .where(sql<boolean>`created_at > ${now}::timestamptz - make_interval(hours => ${CONTEXT_HOURS})`)
    .orderBy("created_at", "desc")
    .limit(CONTEXT_TURNS)
    .execute();
  return rows.reverse().flatMap((r) => [
    { role: "user" as const, content: r.question },
    // An answer with no words (the figures were refused) leaves no assistant turn.
    ...(r.answer ? [{ role: "assistant" as const, content: r.answer }] : []),
  ]);
}

export async function listRemembered(db: Kysely<DB>, merchantId: string, membershipId: string): Promise<Remembered[]> {
  const rows = await db
    .selectFrom("agent_memory")
    .select(["id", "persona", "question", "created_at"])
    .where("merchant_id", "=", merchantId)
    .where("membership_id", "=", membershipId)
    .orderBy("created_at", "desc")
    .limit(LIST_LIMIT)
    .execute();
  return rows.map((r) => ({ id: r.id, persona: r.persona, question: r.question, createdAt: new Date(r.created_at as unknown as string) }));
}

/** "Lupakan percakapan": everything this member's agents kept in this merchant. Returns how many rows went. */
export async function forgetAll(db: Kysely<DB>, merchantId: string, membershipId: string): Promise<number> {
  const result = await db.deleteFrom("agent_memory").where("merchant_id", "=", merchantId).where("membership_id", "=", membershipId).executeTakeFirst();
  return Number(result.numDeletedRows);
}

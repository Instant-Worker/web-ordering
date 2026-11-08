import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { OPEN } from "./draft";
import { voiceFor } from "./conversation";
import { waText, type TextKey } from "./texts";

/*
 * The quiet session (ROB-14b, owner 8 Nov 2026): a guest with an unfinished order who has not written for 10 minutes
 * is asked "Kak, masih bersama kami?"; if nothing comes in 3 minutes after that, the draft is closed and a closing
 * message is sent. Both messages are rows keyed by (last guest message, seq), so a sweep that runs twice, or at the
 * same time, writes each once and needs no table of its own. A new message from the guest starts the count again.
 */

const WARN_AFTER_MS = 10 * 60_000;
const END_AFTER_WARN_MS = 3 * 60_000;
const WARN_SEQ = 90;
const END_SEQ = 91;
const PER_SWEEP = 100;

export async function sweepIdleConversations(db: Kysely<DB>, env: Record<string, string | undefined>, now: Date): Promise<{ warned: number; ended: number }> {
  const report = { warned: 0, ended: 0 };
  const rows = await db
    .selectFrom("wa_order_conversations as c")
    .innerJoin("wa_order_drafts as d", (join) => join.onRef("d.merchant_id", "=", "c.merchant_id").onRef("d.store_id", "=", "c.store_id").onRef("d.peer", "=", "c.peer"))
    .select(["c.id as conversation_id", "c.merchant_id", "c.store_id", "d.id as draft_id", "d.customer_name"])
    .where("d.status", "in", [...OPEN])
    // A guest handed to staff is not the robot's to nudge or close.
    .where("c.agent_state", "=", "active")
    .where("c.last_inbound_at", "<=", new Date(now.getTime() - WARN_AFTER_MS))
    .limit(PER_SWEEP)
    .execute();
  for (const row of rows) {
    const last = await db
      .selectFrom("wa_order_messages")
      .select("id")
      .where("conversation_id", "=", row.conversation_id)
      .where("direction", "=", "in")
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .executeTakeFirst();
    if (!last) continue;
    const warned = await db.selectFrom("wa_order_messages").select("created_at").where("reply_to", "=", last.id).where("seq", "=", WARN_SEQ).executeTakeFirst();
    const voice = await voiceFor(db, env, row.merchant_id, row.store_id);
    if (!voice.enabled) continue;
    const say = async (seq: number, key: TextKey) => {
      const inserted = await db
        .insertInto("wa_order_messages")
        .values({
          conversation_id: row.conversation_id,
          direction: "out",
          status: "queued",
          body: waText(key, voice.tone, { ...voice.base, name: row.customer_name }),
          template_key: key,
          reply_to: last.id,
          seq,
          run_after: now,
          created_at: now,
        })
        .onConflict((oc) => oc.columns(["reply_to", "seq"]).doNothing())
        .returning("id")
        .executeTakeFirst();
      return inserted !== undefined;
    };
    if (!warned) {
      if (await say(WARN_SEQ, "sepi")) report.warned++;
    } else if (now.getTime() - warned.created_at.getTime() >= END_AFTER_WARN_MS) {
      if (await say(END_SEQ, "sepiakhir")) {
        report.ended++;
        await db.updateTable("wa_order_drafts").set({ status: "expired", updated_at: now }).where("id", "=", row.draft_id).where("status", "in", [...OPEN]).execute();
      }
    }
  }
  return report;
}

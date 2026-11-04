import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";

// The inbound WhatsApp router moved to src/server/whatsapp/inbound (ADR-091); this file keeps the
// retention of its events and the old import path.
export { handleOpenWaInbound, type InboundOutcome, type InboundResult, type StopReplyDeps } from "@/server/whatsapp/inbound/router";

/** How long a raw inbound event is kept, and a consent record after its number stops (PM decision of 19 Oct 2026). */
export const INBOUND_RETENTION_DAYS = 90;

/**
 * Retention for inbound WhatsApp events (ADR-065), run from the CRM tick:
 * - an expired chat state (the list a keyword opened) is deleted;
 * - an event that changed nothing is deleted after 90 days;
 * - an activation keeps its consent record (number, merchant, recipient, when, and the provider's
 *   message id) but loses the raw body after 90 days;
 * - that record is deleted 90 days after the number stopped receiving summaries (removed, or declined
 *   later). While the number still receives them, it stays.
 */
export async function pruneInboundEvents(db: Kysely<DB>, now = new Date()): Promise<{ deleted: number; trimmed: number }> {
  const cutoff = new Date(now.getTime() - INBOUND_RETENTION_DAYS * 86_400_000);
  // An open question to a guest (a numbered list) lives 10 minutes; it holds a number, so it goes as soon as it ends (ADR-091).
  await db.deleteFrom("whatsapp_chat_states").where("expires_at", "<", now).execute();
  // A redeem code (ADR-091 part d1) is kept 7 days after it ended (used, replaced or lapsed) so a shift's claims stay checkable; a live one is never deleted.
  const codeCutoff = new Date(now.getTime() - 7 * 86_400_000);
  await db
    .deleteFrom("crm_wa_redeem_codes")
    .where((eb) => eb.or([eb("used_at", "<", codeCutoff), eb("cancelled_at", "<", codeCutoff), eb.and([eb("used_at", "is", null), eb("cancelled_at", "is", null), eb("expires_at", "<", codeCutoff)])]))
    .execute();
  const unused = await db.deleteFrom("whatsapp_inbound_events").where("outcome", "<>", "activated").where("received_at", "<", cutoff).executeTakeFirst();
  const stopped = await db
    .deleteFrom("whatsapp_inbound_events as e")
    .using("owner_summary_recipients as r")
    .whereRef("r.merchant_id", "=", "e.merchant_id")
    .whereRef("r.id", "=", "e.recipient_id")
    .where("e.outcome", "=", "activated")
    .where((eb) =>
      eb.or([
        eb("r.removed_at", "<", cutoff),
        eb.and([eb("r.status", "<>", "active"), eb("r.answered_at", "<", cutoff), eb("r.answered_at", ">", eb.ref("e.received_at"))]),
      ]),
    )
    .executeTakeFirst();
  const trimmed = await db
    .updateTable("whatsapp_inbound_events")
    .set({ payload: null })
    .where("outcome", "=", "activated")
    .where("received_at", "<", cutoff)
    .where("payload", "is not", null)
    .executeTakeFirst();
  return { deleted: Number(unused.numDeletedRows) + Number(stopped.numDeletedRows), trimmed: Number(trimmed.numUpdatedRows) };
}

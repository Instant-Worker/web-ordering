import { createHash } from "node:crypto";
import type { CrmConn } from "./db";
import type { SuppressedReason } from "./suppressed-reasons";

/*
 * Addresses CRM email must not reach (#535). Only a SHA-256 of the lowercased address is stored, so the
 * list outlives an erased profile without being a list of addresses. A hard bounce stops every email to
 * the address (mail to a dead mailbox only costs the sender's reputation); a complaint stops promos.
 */

export type SuppressionReason = "hard_bounce" | "complaint";

export function addressHash(address: string): string {
  return createHash("sha256").update(address.trim().toLowerCase()).digest("hex");
}

export async function emailSuppressions(db: CrmConn, merchantId: string, address: string): Promise<{ hardBounce: boolean; complaint: boolean }> {
  const rows = await db
    .selectFrom("crm_email_suppressions")
    .select("reason")
    .where("merchant_id", "=", merchantId)
    .where("address_hash", "=", addressHash(address))
    .execute();
  return { hardBounce: rows.some((r) => r.reason === "hard_bounce"), complaint: rows.some((r) => r.reason === "complaint") };
}

/** Whether an email of this purpose may go to the address; the reason it may not otherwise. */
export async function emailBlockedReason(db: CrmConn, merchantId: string, address: string, purpose: "transactional" | "marketing"): Promise<Extract<SuppressedReason, "email_bounced" | "email_complained"> | null> {
  const found = await emailSuppressions(db, merchantId, address);
  if (found.hardBounce) return "email_bounced";
  if (found.complaint && purpose === "marketing") return "email_complained";
  return null;
}

export async function suppressAddress(db: CrmConn, merchantId: string, address: string, reason: SuppressionReason, eventId: string | null, now: Date): Promise<void> {
  await db
    .insertInto("crm_email_suppressions")
    .values({ merchant_id: merchantId, address_hash: addressHash(address), reason, event_id: eventId, created_at: now })
    .onConflict((oc) => oc.columns(["merchant_id", "address_hash", "reason"]).doNothing())
    .execute();
}

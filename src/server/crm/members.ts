import { createHash, randomBytes } from "node:crypto";
import { resolveCustomerId } from "./customers";
import { inTransaction, type CrmConn } from "./db";

/**
 * Member QR: the guest's phone shows a short-lived code, a kiosk or Counter scans it, and the order
 * is tied to that customer without anyone typing a phone number on a shared screen. Only the hash
 * of the token is stored, and each token works once.
 */
/** 90 seconds: "Poin saya" draws a new one every 60 (#403), so a photo of the screen is soon useless. */
export const MEMBER_TOKEN_TTL_SECONDS = 90;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function issueMemberToken(
  db: CrmConn,
  merchantId: string,
  customerId: string,
  now = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = `svm_${randomBytes(24).toString("base64url")}`;
  const expiresAt = new Date(now.getTime() + MEMBER_TOKEN_TTL_SECONDS * 1000);
  await db
    .insertInto("crm_member_tokens")
    .values({ merchant_id: merchantId, customer_id: customerId, token_hash: hash(token), expires_at: expiresAt, created_at: now })
    .execute();
  return { token, expiresAt };
}

/** Trades a scanned token for the customer id, once. Returns null for an unknown, used, expired or foreign token. */
export async function redeemMemberToken(
  db: CrmConn,
  merchantId: string,
  token: string,
  deviceId: string | null,
  now = new Date(),
): Promise<string | null> {
  if (!/^svm_[A-Za-z0-9_-]{32}$/.test(token)) return null;
  return inTransaction(db, async (trx) => {
    const row = await trx
      .updateTable("crm_member_tokens as t")
      .set({ used_at: now, used_device_id: deviceId })
      .where("t.token_hash", "=", hash(token))
      .where("t.merchant_id", "=", merchantId)
      .where("t.used_at", "is", null)
      .where("t.expires_at", ">", now)
      .returning("t.customer_id")
      .executeTakeFirst();
    if (!row) return null;
    return resolveCustomerId(trx, merchantId, row.customer_id);
  });
}

/** Clears tokens a day after they expire. */
export async function purgeMemberTokens(db: CrmConn, now: Date): Promise<number> {
  const result = await db
    .deleteFrom("crm_member_tokens")
    .where("expires_at", "<", new Date(now.getTime() - 86_400_000))
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}

import { createHmac } from "node:crypto";
import type { CrmConn } from "./db";
import { unsubscribeSecret } from "./unsubscribe-token";

/*
 * Erasure markers (#624). When a guest's data is erased, one row keeps a salted HMAC of their phone so the
 * same number cannot rebuild a profile from the next order. Only the hash is stored; the key is
 * CRM_UNSUBSCRIBE_SECRET, the CRM's existing server secret, with its own context string so the hash is
 * not reusable as an unsubscribe signature. Rotating that secret makes old markers stop matching, so
 * erased guests could be profiled again: rotate it only when it leaked.
 */

const DEV_KEY = "servana-dev-erasure-key-not-for-production";

function key(env: Record<string, string | undefined> = process.env): string {
  const secret = unsubscribeSecret(env);
  if (secret) return secret;
  // Without the secret a production erasure would store a guessable hash, so it fails instead.
  if (env.NODE_ENV === "production") throw new Error("CRM_UNSUBSCRIBE_SECRET must be set to erase a customer.");
  return DEV_KEY;
}

/** The marker value for one E.164 phone. */
function erasedPhoneHash(phone: string, env?: Record<string, string | undefined>): string {
  return createHmac("sha256", key(env)).update(`erased-identity.v1.phone.${phone}`).digest("hex");
}

export async function markPhonesErased(db: CrmConn, merchantId: string, phones: readonly string[], now: Date): Promise<void> {
  for (const phone of phones) {
    await db
      .insertInto("crm_erased_identities")
      .values({ merchant_id: merchantId, kind: "phone", value_hash: erasedPhoneHash(phone), erased_at: now })
      .onConflict((oc) => oc.columns(["merchant_id", "kind", "value_hash"]).doNothing())
      .execute();
  }
}

export async function isPhoneErased(db: CrmConn, merchantId: string, phone: string): Promise<boolean> {
  const row = await db
    .selectFrom("crm_erased_identities")
    .select("value_hash")
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "phone")
    .where("value_hash", "=", erasedPhoneHash(phone))
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Lifts the marker for one number (#748): a number recycled to someone else, or an erasure made by mistake.
 * The owner types the number again; only its hash is compared. Returns whether a marker was there.
 */
export async function revokePhoneErased(db: CrmConn, merchantId: string, phone: string): Promise<boolean> {
  const result = await db
    .deleteFrom("crm_erased_identities")
    .where("merchant_id", "=", merchantId)
    .where("kind", "=", "phone")
    .where("value_hash", "=", erasedPhoneHash(phone))
    .executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

/** What a guest reads when their number was erased and they try to use it as a member (#624). */
export const ERASED_NUMBER_MESSAGE = "Data nomor ini sudah dihapus dari program pelanggan, jadi voucher dan poin tidak bisa dipakai dengan nomor ini.";

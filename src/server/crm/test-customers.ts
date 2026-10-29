import { sql, type SqlBool } from "kysely";
import { normalizeEmail, normalizePhone } from "./contact";
import type { TestList } from "./contracts";
import { recordConsent } from "./customers";
import { inTransaction, type CrmConn } from "./db";
import { CrmError } from "./errors";
import { ensureProgram, reevaluateTiers } from "./program";

/*
 * Test customers (#630 part 1, ADR-079): added by the owner in Studio so QA can try email promos,
 * unsubscribe and promos on production without a real guest. One is a `crm_customers` row with
 * `is_test` (migration 0100, never changed after insert). Every CRM figure, segment, list and export
 * leaves it out; a promo send reaches it like anyone else, and delivery writes to it only at an address
 * on the owner's test list (`onTestList`, checked in `dispatchDueMessages` just before the provider).
 */

/** SQL: the customer id in `column` is not a test customer; a null id (no customer) passes. For figures over orders, points and vouchers. */
export const notTestCustomer = (merchantId: string, column: string) =>
  sql<SqlBool>`NOT EXISTS (SELECT 1 FROM crm_customers tc WHERE tc.merchant_id = ${merchantId} AND tc.id = ${sql.ref(column)} AND tc.is_test)`;

/** Whether `address` on `channel` is on the owner's test list. No list (not loaded) is an empty one. */
export function onTestList(list: TestList | null | undefined, channel: string, address: string | null): boolean {
  if (!list || !address) return false;
  if (channel === "whatsapp") return list.phones.has(address);
  if (channel === "email") return list.emails.has(address.toLowerCase());
  return false;
}

/**
 * What a test customer's row says about one address (PM CRM, 29 Oct): the channel and whether promos reach
 * it. Promos need the consent ticked and an address on the owner's test list.
 */
export function testReachText(channel: "whatsapp" | "email", consent: boolean, listed: boolean): string {
  const promo = `promo ${channel === "whatsapp" ? "WhatsApp" : "email"}`;
  if (!consent) return listed ? `belum setuju ${promo}` : `belum setuju ${promo} · tidak ada di daftar uji`;
  return listed ? `menerima ${promo}` : `tidak menerima ${promo}, tidak ada di daftar uji`;
}

export interface TestCustomerInput {
  name: string;
  phone: string;
  email: string;
  /** Agreed to promos by WhatsApp; needs the phone. */
  whatsappConsent: boolean;
  /** Agreed to promos by email; needs the email. */
  emailConsent: boolean;
}

/**
 * Adds a test customer with its phone and email and the consents ticked, recorded as given in Studio
 * by `addedBy`. A phone or email that already belongs to a customer here is refused: a real guest's
 * number must never become a test customer's, which would hide their orders from every figure.
 */
export async function addTestCustomer(db: CrmConn, merchantId: string, input: TestCustomerInput, addedBy: string | null, now = new Date()): Promise<string> {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new CrmError("Nama wajib diisi, maksimal 80 karakter.");
  const phone = normalizePhone(input.phone);
  if (input.phone.trim() && !phone) throw new CrmError("Nomor HP tidak valid. Contoh: 0812 3456 7890.");
  const email = normalizeEmail(input.email);
  if (input.email.trim() && !email) throw new CrmError("Alamat email tidak valid.");
  if (!phone && !email) throw new CrmError("Isi nomor HP atau email.");
  if (input.whatsappConsent && !phone) throw new CrmError("Mau terima promo lewat WhatsApp butuh nomor HP.");
  if (input.emailConsent && !email) throw new CrmError("Mau terima promo lewat email butuh alamat email.");

  return inTransaction(db, async (trx) => {
    // The same locks as identifyCustomer, so a guest ordering with this number at this moment cannot slip in.
    for (const key of [phone && `phone:${phone}`, email && `email:${email}`].filter(Boolean) as string[]) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:${merchantId}:${key}`}, 0))`.execute(trx);
    }
    const taken = await trx
      .selectFrom("crm_identities")
      .select("kind")
      .where("merchant_id", "=", merchantId)
      .where("value", "in", [phone, email].filter(Boolean) as string[])
      .executeTakeFirst();
    if (taken) {
      throw new CrmError(`${taken.kind === "phone" ? "Nomor HP" : "Email"} ini sudah dipakai pelanggan lain. Pakai yang lain untuk pelanggan uji.`);
    }
    await ensureProgram(trx, merchantId);
    const { id } = await trx
      .insertInto("crm_customers")
      .values({ merchant_id: merchantId, full_name: name, is_test: true, created_at: now, updated_at: now })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const [kind, value] of [
      ["phone", phone],
      ["email", email],
    ] as const) {
      if (value) await trx.insertInto("crm_identities").values({ merchant_id: merchantId, customer_id: id, kind, value, created_at: now }).execute();
    }
    if (input.whatsappConsent) await recordConsent(trx, merchantId, id, "whatsapp", true, "studio", addedBy, now);
    if (input.emailConsent) await recordConsent(trx, merchantId, id, "email", true, "studio", addedBy, now);
    await reevaluateTiers(trx, merchantId, [id], now, "spend");
    return id;
  });
}

export interface TestCustomerRow {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  /** Agreed to promos by WhatsApp / email (the latest record, `crm_current_consents`). */
  whatsappConsent: boolean;
  emailConsent: boolean;
}

/** The merchant's test customers, newest first, for the owner's list in Studio. */
export async function listTestCustomers(db: CrmConn, merchantId: string): Promise<TestCustomerRow[]> {
  const rows = await db
    .selectFrom("crm_customers as c")
    .select([
      "c.id",
      "c.full_name",
      sql<string | null>`(SELECT value FROM crm_identities WHERE merchant_id = c.merchant_id AND customer_id = c.id AND kind = 'phone' ORDER BY created_at DESC LIMIT 1)`.as("phone"),
      sql<string | null>`(SELECT value FROM crm_identities WHERE merchant_id = c.merchant_id AND customer_id = c.id AND kind = 'email' ORDER BY created_at DESC LIMIT 1)`.as("email"),
      sql<boolean>`COALESCE((SELECT granted FROM crm_current_consents WHERE merchant_id = c.merchant_id AND customer_id = c.id AND channel = 'whatsapp' AND purpose = 'marketing'), false)`.as("whatsapp_consent"),
      sql<boolean>`COALESCE((SELECT granted FROM crm_current_consents WHERE merchant_id = c.merchant_id AND customer_id = c.id AND channel = 'email' AND purpose = 'marketing'), false)`.as("email_consent"),
    ])
    .where("c.merchant_id", "=", merchantId)
    .where("c.is_test", "=", true)
    .where("c.status", "=", "active")
    .orderBy("c.created_at", "desc")
    .execute();
  return rows.map((r) => ({ id: r.id, name: r.full_name, phone: r.phone, email: r.email, whatsappConsent: r.whatsapp_consent, emailConsent: r.email_consent }));
}

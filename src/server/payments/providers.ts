import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { snapPaymentCode } from "./midtrans/methods";
import { secretsConfigured } from "./secrets";

/*
 * Which Servana payment methods (`payment_methods.code`) a merchant's payment gateway can take. Only
 * these are linked to the gateway (`merchant_payment_methods.integration_id`) and offered to guests
 * paying first. Cash and EDC cards are taken at the counter and never go through a gateway, so Counter
 * keeps them whatever gateway the merchant connects (ADR-034).
 */
export function gatewayCanTake(providerCode: string, methodCode: string): boolean {
  if (providerCode === "midtrans") return snapPaymentCode(methodCode) !== null;
  return false;
}

/** The merchant's payment gateway that takes new payments right now. */
export interface GatewayOn {
  integrationId: string;
  providerCode: string;
  /** The provider's display name, e.g. "Midtrans Snap". */
  name: string;
}

/**
 * The one rule for "the merchant's gateway is on", used by the guest page, checkout and the Studio
 * checks alike: the account is switched on, its server key is stored, and this server can decrypt it
 * (PAYMENT_SECRETS_KEY). Otherwise checkout for pay-first channels is the demo.
 */
export async function isGatewayOn(db: Kysely<DB> | Transaction<DB>, merchantId: string): Promise<GatewayOn | null> {
  if (!secretsConfigured()) return null;
  const row = await db
    .selectFrom("integrations as i")
    .innerJoin("integration_providers as p", "p.code", "i.provider_code")
    .innerJoin("integration_secrets as s", (join) => join.onRef("s.integration_id", "=", "i.id").onRef("s.merchant_id", "=", "i.merchant_id"))
    .select(["i.id", "i.provider_code", "p.name"])
    .where("i.merchant_id", "=", merchantId)
    .where("i.store_id", "is", null)
    .where("i.status", "=", "active")
    .where("p.category", "=", "payment")
    .executeTakeFirst();
  return row ? { integrationId: row.id, providerCode: row.provider_code, name: row.name } : null;
}

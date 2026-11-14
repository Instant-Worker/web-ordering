import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { orderCodeOfPayMethod } from "@/lib/payments/pay-methods";
import { isGatewayOn } from "@/server/payments/providers";

/*
 * Switching a method on in the Servana Pay screen of Studio also gives the merchant that method in Order's catalog
 * (`merchant_payment_methods`), because the guest page lists methods from there and Pay's switch only filters them
 * (PAY-13). Switching it off is left to Pay's switch alone, so a method the merchant turned off in Order stays off.
 */
export async function ensureOrderMethod(db: Kysely<DB>, merchantId: string, payMethod: string): Promise<void> {
  const code = orderCodeOfPayMethod(payMethod);
  if (!code) return;
  const gateway = await isGatewayOn(db, merchantId);
  await db
    .insertInto("merchant_payment_methods")
    .values({ merchant_id: merchantId, payment_method_code: code, integration_id: gateway?.integrationId ?? null, is_enabled: true })
    .onConflict((oc) => oc.columns(["merchant_id", "payment_method_code"]).doUpdateSet({ is_enabled: true, integration_id: gateway?.integrationId ?? null }))
    .execute();
}

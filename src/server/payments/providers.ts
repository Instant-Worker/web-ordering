import { snapPaymentCode } from "./midtrans/methods";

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

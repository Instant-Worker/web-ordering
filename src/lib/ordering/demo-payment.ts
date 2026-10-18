import type { DemoOrder } from "@/types/ordering";

export const DEMO_VIRTUAL_ACCOUNT_NUMBER = "8808 0812 3456 7890";

export function createDemoOrder({
  id,
  tenantId,
  amountRupiah,
  paymentChannel,
}: Omit<DemoOrder, "status">): DemoOrder {
  if (!Number.isInteger(amountRupiah) || amountRupiah < 1) {
    throw new Error("A demo order needs a positive whole-IDR amount");
  }

  return {
    id,
    tenantId,
    amountRupiah,
    paymentChannel,
    status: "DEMO_VERIFIED",
  };
}

/** Up to five letters of the merchant's slug, for a demo order number such as "KEDAI-DEMO-1A2B3C4D". */
export function demoPrefix(slug: string): string {
  return slug.replace(/[^a-z0-9]/gi, "").slice(0, 5).toUpperCase() || "DEMO";
}

import "server-only";
import type { Transaction } from "kysely";
import type { DB } from "@/server/db/types";

/**
 * An order was placed with add-on offers the guest accepted (ORD2-18b-2): ties them to the order so the sale is
 * credited when it completes. An offer tied to an order that expired or was cancelled can be tied again, because
 * that sale never happened; one tied to a live order stays with it. Lives on the ordering side because it reads
 * `orders`, which CRM code may not (ADR-018).
 */
export async function linkAcceptedOffers(
  trx: Transaction<DB>,
  input: { merchantId: string; storeId: string; orderId: string; impressionIds: readonly string[] },
): Promise<number> {
  if (!input.impressionIds.length) return 0;
  const rows = await trx
    .updateTable("crm_offer_impressions")
    .set({ source_order_id: input.orderId })
    .where("merchant_id", "=", input.merchantId)
    .where("store_id", "=", input.storeId)
    .where("id", "in", [...input.impressionIds])
    .where("outcome", "=", "accepted")
    .where((eb) =>
      eb.or([
        eb("source_order_id", "is", null),
        eb.exists(eb.selectFrom("orders as o").select("o.id").whereRef("o.id", "=", "crm_offer_impressions.source_order_id").where("o.status", "in", ["expired", "cancelled"])),
      ]),
    )
    .returning("id")
    .execute();
  return rows.length;
}

/**
 * Stamps the placed order with the guest's arm of Kak Servi's random split (ROB-06a), read from the assignment the
 * browser carried. An id that is not this merchant's assignment stamps nothing; the order is never refused for it.
 * Lets the Hasil report compare order value per arm, control included.
 */
export async function stampOrderArm(trx: Transaction<DB>, input: { merchantId: string; orderId: string; assignmentId: string | null | undefined }): Promise<void> {
  if (!input.assignmentId) return;
  const assignment = await trx.selectFrom("robot_arm_assignment").select("arm").where("merchant_id", "=", input.merchantId).where("id", "=", input.assignmentId).executeTakeFirst();
  if (!assignment) return;
  await trx.updateTable("orders").set({ robot_arm: assignment.arm, robot_assignment_id: input.assignmentId }).where("merchant_id", "=", input.merchantId).where("id", "=", input.orderId).execute();
}

import type { Json } from "@/server/db/types";
import type { CounterContext } from "./context";

/*
 * Member vouchers used and removed at the till (#403, ADR-077, PM conditions on #607). Each use and
 * each removal is a row in `counter_member_voucher_events`, kept after the discount row is gone:
 * the shift anomaly counts uses per guest per shift from it, so use, remove, use counts twice. A
 * removal is also written to `settings_audit_log` for the manager, as other changes at the till are.
 */

export interface MemberVoucherEvent {
  action: "applied" | "removed";
  orderId: string;
  /** The order's own shift: counted only when no shift is open on this device. */
  orderShiftId: string | null;
  customerId: string;
  /** Already masked (maskPhone); the full number is never stored here. */
  phoneMasked: string;
  discountId: string;
  redemptionId: string;
  voucherName: string;
  amount: number;
}

/** The shift the event counts for: the one open on this device (the cashier acting), else the order's own. */
async function eventShift(ctx: Pick<CounterContext, "db" | "device">, orderShiftId: string | null): Promise<string | null> {
  const open = await ctx.db
    .selectFrom("cashier_shifts")
    .select("id")
    .where("device_id", "=", ctx.device.id)
    .where("store_id", "=", ctx.device.storeId)
    .where("status", "=", "open")
    .executeTakeFirst();
  return open?.id ?? orderShiftId;
}

export async function recordMemberVoucherEvent(ctx: CounterContext, event: MemberVoucherEvent): Promise<void> {
  await ctx.db
    .insertInto("counter_member_voucher_events")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      order_id: event.orderId,
      shift_id: await eventShift(ctx, event.orderShiftId),
      action: event.action,
      customer_id: event.customerId,
      phone_masked: event.phoneMasked,
      discount_id: event.discountId,
      redemption_id: event.redemptionId,
      voucher_name: event.voucherName,
      amount: event.amount,
      membership_id: ctx.actor.membershipId,
      device_id: ctx.device.id,
      created_at: ctx.now,
    })
    .execute();
  if (event.action !== "removed") return;
  await ctx.db
    .insertInto("settings_audit_log")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      table_name: "order_discounts",
      record_id: event.discountId,
      changed_by: ctx.actor.membershipId,
      changed_via: "system",
      device_id: ctx.device.id,
      old_value: JSON.stringify({ orderId: event.orderId, name: event.voucherName, amount: event.amount, redemptionId: event.redemptionId, phone: event.phoneMasked }) as unknown as Json,
      new_value: JSON.stringify({ reason: "member_voucher_removed", orderId: event.orderId }) as unknown as Json,
      created_at: ctx.now,
    })
    .execute();
}

/** Numbers the guest proved, on Servana Order or at the till: replaced only by another proof (QA M1 on #610). */
export const PROVEN_ORIGINS: ReadonlySet<string> = new Set(["guest_proven", "counter_proven"]);

/** What writing a number event needs: Counter's context, or the verify route's parts of it. */
export type NumberEventContext = Pick<CounterContext, "db" | "device" | "actor" | "now">;

export type NumberEventSource = "order_create" | "lookup" | "receipt" | "proof";

/**
 * A number put on an order at the till (#608, ADR-077, PM on #610): typed in the cart (`order_create`),
 * kept by "Cari" in Pelanggan (`lookup`), "Nomor lain" for the struk (`receipt`), or proved by the guest
 * (`proof`). The shift anomaly counts the completed orders per number from the cashier's rows, never
 * from `proof`; the number itself is read from the order. A replacement (QA M1 on #610) also keeps both
 * numbers masked and writes an audit row, so the owner sees it on the shift page.
 * A cart's number counts for the order's own shift; the others for the shift open on this device.
 */
export async function recordCustomerNumberEvent(
  ctx: NumberEventContext,
  event: { orderId: string; source: NumberEventSource; orderShiftId: string | null; phoneMasked: string; previousPhoneMasked?: string | null },
): Promise<void> {
  const previous = event.previousPhoneMasked ?? null;
  await ctx.db
    .insertInto("counter_customer_number_events")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      order_id: event.orderId,
      shift_id: event.source === "order_create" ? event.orderShiftId : await eventShift(ctx, event.orderShiftId),
      source: event.source,
      phone_masked: event.phoneMasked,
      previous_phone_masked: previous,
      membership_id: ctx.actor.membershipId,
      device_id: ctx.device.id,
      created_at: ctx.now,
    })
    .execute();
  if (previous === null) return;
  await ctx.db
    .insertInto("settings_audit_log")
    .values({
      merchant_id: ctx.device.merchantId,
      store_id: ctx.device.storeId,
      table_name: "orders",
      record_id: event.orderId,
      changed_by: ctx.actor.membershipId,
      changed_via: "console",
      device_id: ctx.device.id,
      old_value: JSON.stringify({ customerPhone: previous }) as unknown as Json,
      new_value: JSON.stringify({ customerPhone: event.phoneMasked, reason: "customer_phone_replaced", via: event.source }) as unknown as Json,
      created_at: ctx.now,
    })
    .execute();
}

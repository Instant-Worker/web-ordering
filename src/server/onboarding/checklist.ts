import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { PaymentConfigError, checkMerchantCoverage } from "@/server/payments/methods";
import { getGatewayAccount } from "@/server/payments/gateway";
import { isGatewayOn } from "@/server/payments/providers";
import { accessibleStoreIds } from "@/server/stores/access";
import { countTestOrders } from "@/server/order/test-orders";
import { getBusinessProfile, setupCardHiddenAt } from "./profile";

/*
 * The "Siap terima pesanan" card on Ringkasan (#159, artboard on-5): six steps, each checked from what
 * is really in the database, never from a click. The card goes away once every step is done, or when
 * the owner hides it.
 */

export type StepKey = "account" | "menu" | "payment" | "brand" | "tables" | "try";

export interface ChecklistStep {
  key: StepKey;
  done: boolean;
}

export interface Checklist {
  steps: ChecklistStep[];
  doneCount: number;
  dishCount: number;
  tableCount: number;
  /** Stores with the gateway on that still take a channel at the counter: the one-tap switch is offered. */
  counterChannels: number;
  gatewayOn: boolean;
  /** The gateway is on with a sandbox (test) account: it takes no real money, so the step is not done (#332). */
  gatewaySandbox: boolean;
  /** Test orders still on Counter (ADR-058), for "Hapus pesanan uji". */
  testOrders: number;
  hidden: boolean;
  /** True when the card should not be shown: everything done or hidden by the owner. */
  finished: boolean;
}

/**
 * `storeIds` is the person's store reach (null for every store). Only the test-order count uses it, so
 * the number on "Hapus pesanan uji" is what the button deletes for them (review of #218).
 */
export async function getOnboardingChecklist(
  db: Kysely<DB>,
  merchantId: string,
  storeIds: readonly string[] | null = null,
): Promise<Checklist> {
  const [profile, hiddenAt, dishes, tables, brand, orders, gateway, counter, testOrders] = await Promise.all([
    getBusinessProfile(db, merchantId),
    setupCardHiddenAt(db, merchantId),
    db
      .selectFrom("dishes")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("merchant_id", "=", merchantId)
      .where("kind", "=", "item")
      .where("deleted_at", "is", null)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("dining_tables as t")
      .innerJoin("stores as s", "s.id", "t.store_id")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("s.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .where("t.is_active", "=", true)
      .executeTakeFirstOrThrow(),
    db.selectFrom("merchant_brand").select(["logo_url", "mark_url"]).where("merchant_id", "=", merchantId).executeTakeFirst(),
    db.selectFrom("orders").select("id").where("merchant_id", "=", merchantId).limit(1).executeTakeFirst(),
    liveGateway(db, merchantId),
    db
      .selectFrom("store_channels as sc")
      .innerJoin("stores as s", "s.id", "sc.store_id")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("s.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .where("s.is_active", "=", true)
      .where("sc.is_enabled", "=", true)
      .where("sc.channel", "in", ["dine_in", "takeaway"])
      .where("sc.payment_timing", "=", "pay_at_counter")
      .executeTakeFirstOrThrow(),
    countTestOrders(db, merchantId, storeIds),
  ]);
  const dishCount = Number(dishes.n);
  const tableCount = Number(tables.n);
  const steps: ChecklistStep[] = [
    { key: "account", done: profile !== null },
    { key: "menu", done: dishCount > 0 },
    { key: "payment", done: gateway.live },
    { key: "brand", done: Boolean(brand?.logo_url || brand?.mark_url) },
    { key: "tables", done: tableCount > 0 },
    // A test order counts: trying the guest page is the step (ADR-058).
    { key: "try", done: orders !== undefined },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const hidden = hiddenAt !== null;
  return {
    steps,
    doneCount,
    dishCount,
    tableCount,
    counterChannels: gateway.live ? Number(counter.n) : 0,
    gatewayOn: gateway.on,
    gatewaySandbox: gateway.on && !gateway.live,
    testOrders,
    hidden,
    finished: hidden || doneCount === steps.length,
  };
}

/**
 * Whether the gateway is on, and on with a production account. A sandbox account is "on" for the
 * guest page (ADR-034) but takes no real money, so the card neither ticks it nor offers the switch.
 */
async function liveGateway(db: Kysely<DB>, merchantId: string): Promise<{ on: boolean; live: boolean }> {
  const on = await isGatewayOn(db, merchantId);
  if (!on) return { on: false, live: false };
  const account = await getGatewayAccount(db, merchantId);
  return { on: true, live: account?.environment === "production" };
}

export class SwitchError extends Error {}

/**
 * "Ganti ke bayar tiap pesan" after the gateway is connected (design decision 17 Okt 2026): every
 * enabled own channel at the counter, in every active store, becomes paid per order, in one transaction
 * that is checked against the payment methods (checkMerchantCoverage) and rolled back if a store would be
 * left without a method the gateway can take. Running it again changes nothing.
 */
export async function switchToPayPerOrder(db: Kysely<DB>, actor: Actor): Promise<number> {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new SwitchError("Akun Anda hanya mengelola cabang tertentu. Minta pemilik usaha mengganti cara bayar.");
  }
  const gateway = await liveGateway(db, actor.merchantId);
  if (!gateway.on) {
    throw new SwitchError("Pembayaran online belum tersambung. Sambungkan dulu di Pembayaran.");
  }
  if (!gateway.live) {
    throw new SwitchError("Akun Midtrans masih mode uji coba, jadi tamu belum bisa bayar sungguhan. Simpan kunci production dulu di Pembayaran.");
  }
  try {
    return await db.transaction().execute(async (trx) => {
      const changed = await trx
        .updateTable("store_channels")
        .set({ payment_timing: "pay_per_order" })
        .where("payment_timing", "=", "pay_at_counter")
        .where("is_enabled", "=", true)
        .where("channel", "in", ["dine_in", "takeaway"])
        .where("store_id", "in", (eb) =>
          eb.selectFrom("stores").select("id").where("merchant_id", "=", actor.merchantId).where("deleted_at", "is", null).where("is_active", "=", true),
        )
        .returning(["store_id", "channel"])
        .execute();
      if (changed.length === 0) return 0;
      await checkMerchantCoverage(trx, actor.merchantId);
      for (const row of changed) {
        await audit(trx, actor, "store_channels", row.store_id, { channel: row.channel, paymentTiming: "pay_at_counter" }, { channel: row.channel, paymentTiming: "pay_per_order" });
      }
      return changed.length;
    });
  } catch (error) {
    if (error instanceof PaymentConfigError) throw new SwitchError(error.message);
    throw error;
  }
}

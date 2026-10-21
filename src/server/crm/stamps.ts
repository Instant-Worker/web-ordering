import { sql } from "kysely";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { isVerified } from "./customers";
import { CrmError } from "./errors";
import { debitPoints } from "./points";
import { programForEarning, readProgram, type Program } from "./program";
import { issueVoucher } from "./vouchers";

/** The ledger note on the stamps a full card spends (ADR-075). */
export const STAMP_CARD_FULL_NOTE = "Kartu stempel penuh";

/**
 * Whether the reward item can be had now where the card fills (T-31). CRM cannot read the menu
 * (ADR-019), so crm-bridge `stampRewardOnSale` answers it; a caller without a menu passes nothing.
 */
export type RewardOnSale = (dishId: string) => Promise<boolean>;

/**
 * Turns every full stamp card of one customer into a free-item voucher (ADR-075). Runs after an order
 * earns a stamp and after the customer's number is verified. Under the customer row lock, while the
 * open stamps fill a card it issues one voucher from the stamp reward programme and spends one card,
 * with a key per card, so a repeated order snapshot never issues twice.
 *
 * Nothing happens in points mode, while the programme is paused, before the owner picked the reward
 * item, or while the programme asks for a verified number the customer does not have yet: the stamps
 * stay, and the guest card says the card is full and waits for verification. Nothing happens either while
 * `rewardOnSale` says the item is Habis or not sold there: the stamps stay for a later order (T-31).
 */
export async function fillStampCards(trx: CrmTx, merchantId: string, customerId: string, program: Program, now: Date, rewardOnSale?: RewardOnSale): Promise<number> {
  if (program.mode !== "stamps" || !program.isActive || !program.stampRewardProgramId) return 0;
  const customer = await trx
    .selectFrom("crm_customers")
    .select("status")
    .where("merchant_id", "=", merchantId)
    .where("id", "=", customerId)
    .forUpdate()
    .executeTakeFirst();
  if (customer?.status !== "active") return 0;
  if (program.redeemRequiresVerified && !(await isVerified(trx, merchantId, customerId))) return 0;

  let onSale: boolean | null = null;
  let issued = 0;
  for (;;) {
    if ((await openStamps(trx, merchantId, customerId, now)) < program.stampsPerCard) return issued;
    if (rewardOnSale && onSale === null) {
      const reward = await trx
        .selectFrom("crm_voucher_programs")
        .select("free_dish_id")
        .where("merchant_id", "=", merchantId)
        .where("id", "=", program.stampRewardProgramId)
        .executeTakeFirst();
      onSale = Boolean(reward?.free_dish_id) && (await rewardOnSale(reward!.free_dish_id!));
    }
    if (onSale === false) return issued;
    const cards = await trx
      .selectFrom("crm_point_transactions")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("merchant_id", "=", merchantId)
      .where("customer_id", "=", customerId)
      .where("idempotency_key", "like", `stamp-card:${customerId}:%`)
      .executeTakeFirstOrThrow();
    let voucher: { id: string };
    try {
      voucher = await issueVoucher(trx, { merchantId, programId: program.stampRewardProgramId, customerId, reason: "reward", now });
    } catch (error) {
      // The reward programme was switched off or ended by hand. The stamps stay for the next try; an
      // order sync or a sign-in must not fail over it. issueVoucher refuses before it writes anything.
      if (error instanceof CrmError) {
        console.error(`stamp card reward for merchant ${merchantId} not issued`, error.message);
        return issued;
      }
      throw error;
    }
    await debitPoints(trx, {
      merchantId,
      customerId,
      kind: "redeem",
      points: program.stampsPerCard,
      idempotencyKey: `stamp-card:${customerId}:${toInt(cards.count) + 1}`,
      reference: voucher.id,
      note: STAMP_CARD_FULL_NOTE,
      now,
    });
    issued += 1;
  }
}

/**
 * A customer's stamps that are still live: a lot past its date is the expiry job's to close, so the
 * cached balance can count it for a while. The full-card check and the guest card both read this.
 */
export async function openStamps(db: CrmConn, merchantId: string, customerId: string, now: Date): Promise<number> {
  const open = await db
    .selectFrom("crm_point_lots")
    .select((eb) => eb.fn.coalesce(eb.fn.sum<string>("points_remaining"), sql<string>`0`).as("stamps"))
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("expires_at", ">", now)
    .executeTakeFirstOrThrow();
  return toInt(open.stamps);
}

/** `fillStampCards` in its own transaction, for a number that was just verified. */
export async function fillStampCardsAfterVerification(db: CrmConn, merchantId: string, customerId: string, now: Date, rewardOnSale?: RewardOnSale): Promise<number> {
  // A merchant without a stamp programme gets no programme row from a sign-in.
  if ((await readProgram(db, merchantId))?.mode !== "stamps") return 0;
  return inTransaction(db, async (trx) => fillStampCards(trx, merchantId, customerId, await programForEarning(trx, merchantId), now, rewardOnSale));
}

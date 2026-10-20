import { sql } from "kysely";
import { inTransaction, type CrmConn } from "./db";
import { CrmError } from "./errors";
import { oneOffVoucherProgram, type PromoReward } from "./quick-promo";
import { assertCustomerInScope, type StoreScope } from "./scope";
import { getVoucherProgram, issueVoucher } from "./vouchers";

/** How long a voucher given on the customer page lasts (design crm-3: "Berlaku 30 hari"). */
export const GIVE_VOUCHER_DAYS = 30;

/** A repeat within this window with the same reward returns the first voucher: a double tap is one gift. */
const REPEAT_WINDOW_MS = 30_000;

/** The three choices of "Beri voucher" (design crm-3). The dish is picked from the menu on the spot. */
export const GIVE_CHOICES = ["amount", "percent", "free_dish"] as const;
export type GiveChoice = (typeof GIVE_CHOICES)[number];

export function giveReward(choice: GiveChoice, dishId: string | null): Exclude<PromoReward, { kind: "none" }> {
  if (choice === "amount") return { kind: "amount", amount: 10_000, minSpend: 0 };
  if (choice === "percent") return { kind: "percent", percent: 10, maxDiscount: null, minSpend: 0 };
  if (!dishId) throw new CrmError("Pilih item yang digratiskan.");
  return { kind: "free_dish", dishId, minSpend: 0 };
}

export interface GivenVoucher {
  voucherId: string;
  programId: string;
  code: string;
  name: string;
  expiresAt: Date;
  /** False when a repeat of the same tap returned the first gift. */
  created: boolean;
}

/**
 * "Beri voucher" (#400 unit 9): a one-off voucher programme for this reward and one voucher of it for
 * this customer, in one transaction. Staff limited to some stores give only to their stores' customers.
 */
export async function giveVoucher(
  db: CrmConn,
  merchantId: string,
  input: { customerId: string; choice: GiveChoice; dishId: string | null; issuedBy: string | null; scope: StoreScope },
  known: { dishIds: ReadonlySet<string>; dishNames: ReadonlyMap<string, string> },
  now = new Date(),
): Promise<GivenVoucher> {
  const reward = giveReward(input.choice, input.dishId);
  if (reward.kind === "free_dish" && !known.dishIds.has(reward.dishId)) throw new CrmError("Item menu tidak ditemukan. Muat ulang halaman.");
  await assertCustomerInScope(db, merchantId, input.customerId, input.scope);
  return inTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:give:${merchantId}:${input.customerId}`}, 0))`.execute(trx);
    const recent = await trx
      .selectFrom("crm_vouchers as v")
      .innerJoin("crm_voucher_programs as p", "p.id", "v.program_id")
      .select(["v.id", "v.program_id", "v.code", "v.expires_at", "p.name", "p.discount_type", "p.value", "p.free_dish_id"])
      .where("v.merchant_id", "=", merchantId)
      .where("v.customer_id", "=", input.customerId)
      .where("v.reason", "=", "manual")
      // A voided gift ("Batalkan") is not a repeat to hand back (review of #511, major 1).
      .where("v.status", "=", "active")
      .where("p.is_one_off", "=", true)
      .where("v.issued_at", ">", new Date(now.getTime() - REPEAT_WINDOW_MS))
      .$if(input.issuedBy !== null, (q) => q.where("v.issued_by", "=", input.issuedBy))
      .orderBy("v.issued_at", "desc")
      .executeTakeFirst();
    const same =
      recent &&
      recent.discount_type === reward.kind &&
      (reward.kind === "free_dish" ? recent.free_dish_id === reward.dishId : Number(recent.value) === (reward.kind === "amount" ? reward.amount : reward.percent));
    if (recent && same) {
      return { voucherId: recent.id, programId: recent.program_id, code: recent.code, name: recent.name, expiresAt: recent.expires_at, created: false };
    }
    const programId = (await oneOffVoucherProgram(trx, merchantId, reward, GIVE_VOUCHER_DAYS, known))!;
    const program = (await getVoucherProgram(trx, merchantId, programId))!;
    const voucher = await issueVoucher(trx, { merchantId, programId, customerId: input.customerId, reason: "manual", now, issuedBy: input.issuedBy });
    return { voucherId: voucher.id, programId, code: voucher.code, name: program.name, expiresAt: voucher.expiresAt, created: true };
  });
}

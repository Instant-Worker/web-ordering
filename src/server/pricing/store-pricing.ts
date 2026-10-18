import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { selectChargeRules, type ChargeRuleInput, type TotalRounding } from "./order-pricing";

/** The charge rules and total rounding one store uses on one channel, read from the merchant's config. */
export async function loadStorePricing(
  db: Kysely<DB>,
  merchantId: string,
  storeId: string,
  channel: string,
): Promise<{ rules: ChargeRuleInput[]; rounding: TotalRounding }> {
  const [ruleRows, roundingRows] = await Promise.all([
    db
      .selectFrom("charge_rules")
      .selectAll()
      .where("merchant_id", "=", merchantId)
      .where("archived_at", "is", null)
      .where((eb) => eb.or([eb("store_id", "is", null), eb("store_id", "=", storeId)]))
      .execute(),
    db
      .selectFrom("merchant_rounding")
      .select(["store_id", "mode"])
      .where("merchant_id", "=", merchantId)
      .where((eb) => eb.or([eb("store_id", "is", null), eb("store_id", "=", storeId)]))
      .execute(),
  ]);

  const rules = selectChargeRules(
    ruleRows.map((row) => ({ ...row, storeId: row.store_id, isActive: row.is_active })),
    storeId,
    channel,
  ).map(
    (row): ChargeRuleInput => ({
      ruleId: row.id,
      type: row.type,
      code: row.code,
      name: row.name,
      sequence: row.sequence,
      base: row.base as ChargeRuleInput["base"],
      rate: row.rate,
      fixedAmount: row.fixed_amount === null ? null : Number(row.fixed_amount),
      isInclusive: row.is_inclusive,
      exemptTaxCategoryIds: row.exempt_tax_category_ids,
      rounding: row.rounding as ChargeRuleInput["rounding"],
    }),
  ).sort((a, b) => a.sequence - b.sequence || a.code.localeCompare(b.code));

  const rounding = (roundingRows.find((row) => row.store_id === storeId) ?? roundingRows.find((row) => row.store_id === null))
    ?.mode as TotalRounding | undefined;
  return { rules, rounding: rounding ?? "none" };
}

/**
 * Whether one payment method row lets Counter take money at the till: switched on, a method Counter
 * takes without a gateway (Tunai or an EDC card), and, for a store row limited to some sources, one that
 * includes Counter ("console"). The one rule for the guest page and placement (`storesTakingCounterMoney`)
 * and for Pembayaran's coverage check (`checkStoreCoverage`), so they cannot disagree (review 5566869963
 * of #201). Counter's own payment check reads the same fields (src/server/counter/payments.ts).
 */
export const TILL_TYPES: ReadonlySet<string> = new Set(["cash", "card_present"]);

export function takesMoneyAtTill(row: { isEnabled: boolean; type: string | undefined; sources?: readonly string[] | null }): boolean {
  return row.isEnabled && TILL_TYPES.has(row.type ?? "") && (!row.sources || row.sources.includes("console"));
}

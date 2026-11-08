/** What the "Hasil rekomendasi dan tawaran" card shows, worked out from the per-source counts (ORD2-18c). */
export const OFFER_PERIODS = [7, 30, 90] as const;
export type OfferPeriod = (typeof OFFER_PERIODS)[number];

/** Below this many offers shown, percentages say little, so the card shows the counts alone. */
export const OFFER_SPARSE_BELOW = 30;

export function parseOfferPeriod(value: string | undefined): OfferPeriod {
  const days = Number(value);
  return (OFFER_PERIODS as readonly number[]).includes(days) ? (days as OfferPeriod) : 30;
}

export interface OfferSourceRow {
  source: "rule" | "habit" | "pairing" | "popular";
  shown: number;
  accepted: number;
  purchased: number;
  revenue: number;
}

export interface OfferResults {
  shown: number;
  accepted: number;
  purchased: number;
  revenue: number;
  /** Share of shown offers the guest took; null while nothing was shown. */
  acceptRate: number | null;
  /** Extra revenue per order that bought an offer; null when none did. */
  revenuePerSale: number | null;
  sparse: boolean;
}

export function summarizeOfferResults(rows: readonly OfferSourceRow[]): OfferResults {
  const sum = (key: "shown" | "accepted" | "purchased" | "revenue") => rows.reduce((total, row) => total + row[key], 0);
  const shown = sum("shown");
  const purchased = sum("purchased");
  const revenue = sum("revenue");
  return {
    shown,
    // `accepted` in the counts means taken or later bought, so a bought offer is never missing from it.
    accepted: sum("accepted"),
    purchased,
    revenue,
    acceptRate: shown > 0 ? sum("accepted") / shown : null,
    revenuePerSale: purchased > 0 ? Math.round(revenue / purchased) : null,
    sparse: shown < OFFER_SPARSE_BELOW,
  };
}

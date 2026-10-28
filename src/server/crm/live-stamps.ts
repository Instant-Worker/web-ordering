import { sql } from "kysely";

/**
 * A customer's live stamps, as SQL on `crm_customers as c`: what their unexpired lots still hold. The
 * cached `points_balance` counts a stamp past its date until the nightly sweep closes it, so every
 * screen and file that shows, filters or orders stamps reads this one definition instead (#574 review,
 * #601): Daftar pelanggan and its panel, the customer page, the member report and its CSV, the CRM
 * home's outstanding figure, Riwayat stempel's "Stempel beredar", the guest's card and Counter's.
 */
export function liveStampsOf(now: Date) {
  return sql<string>`coalesce((
    SELECT sum(l.points_remaining)
    FROM crm_point_lots l
    WHERE l.merchant_id = c.merchant_id
      AND l.customer_id = c.id
      AND l.expires_at > ${now}
  ), 0)`;
}

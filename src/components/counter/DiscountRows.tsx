"use client";

import { rupiah } from "./format";

/*
 * The order's discounts on the order sheet, each with "Hapus" while it can still be taken off (#413).
 * Only a manual discount offers it: a Studio promo or a member's voucher is not the cashier's to
 * remove (the server refuses a voucher). Who may remove one is the server's call (ADR-057): a holder
 * of `order.discount`, or the cashier who asked a manager to approve it; anyone else gets the
 * server's message.
 */

export interface DiscountRow {
  id: string;
  name: string;
  amount: number;
  reason: string | null;
  /** Typed in at the till, not a promo or a voucher; an older server does not say, and offers nothing. */
  manual?: boolean;
}

export function DiscountRows({
  discounts,
  removable,
  busy,
  onRemove,
}: {
  discounts: readonly DiscountRow[];
  /** The order can still change and is not paid: a discount is never removed from a paid order. */
  removable: boolean;
  busy: boolean;
  onRemove: (discount: DiscountRow) => void;
}) {
  return (
    <>
      {discounts.map((d) => (
        <div key={d.id}>
          <dt>
            {d.name}
            {d.reason ? ` · ${d.reason}` : ""}
          </dt>
          <dd className="c-discount-amount">
            −{rupiah(d.amount)}
            {removable && d.manual ? (
              <button type="button" className="c-btn c-btn-quiet c-discount-remove" disabled={busy} aria-label={`Hapus diskon ${d.name}`} onClick={() => onRemove(d)}>
                Hapus
              </button>
            ) : null}
          </dd>
        </div>
      ))}
    </>
  );
}

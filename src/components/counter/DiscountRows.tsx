"use client";

import { rupiah } from "./format";

/*
 * The order's discounts on the order sheet, each with "Hapus" while it can still be taken off (#413).
 * A manual discount offers it, and a member's voucher used at the till (#403), which goes back to
 * the guest. A Studio promo, or a voucher the guest used on their own phone, does not. Who may remove one is the server's call (ADR-057): a holder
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
  /** A member's voucher used at the till: removing it gives the voucher back (#403). */
  memberVoucher?: boolean;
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
            {removable && (d.manual || d.memberVoucher) ? (
              <button
                type="button"
                className="c-btn c-btn-quiet c-discount-remove"
                disabled={busy}
                aria-label={
                  d.memberVoucher
                    ? `Hapus voucher ${d.name}`
                    : `Hapus diskon ${d.name}`
                }
                onClick={() => onRemove(d)}
              >
                Hapus
              </button>
            ) : null}
          </dd>
        </div>
      ))}
    </>
  );
}

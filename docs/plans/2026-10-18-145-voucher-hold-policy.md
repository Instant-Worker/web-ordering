# Personal voucher hold follows the payment, and a voucher used twice is recorded (#145, PM decision)

## Problem

The PM decided on 18 Oct 2026 (issue comment 6250542093) to take option (a) with the safeguard from option (b):

1. A personal voucher stays held while its order waits for payment, until the payment is paid, fails, expires or is cancelled. The hold has no time limit of its own.
2. While the voucher is held, another order gets "Voucher ini sedang dipakai di pesanan lain yang belum dibayar." and never a 500.
3. If a paid status arrives after the hold was released and the voucher went to another order, the order stays paid at what the guest paid. Its discount is recorded as "Voucher terpakai ganda" and counts in the anomaly score.

## Research

- `src/server/crm/vouchers.ts` `holdVoucherForOrder` wrote `hold_expires_at = now + POINT_HOLD_MINUTES` (15). The CRM tick's `releaseExpiredVoucherHolds` freed it then, whatever the payment was doing. A store with `payment_timeout_min` above 15 freed the voucher while the payment could still be paid. Reproduced with a 30-minute timeout: the hold was released by the 25-minute tick.
- A payment can open after placement (Snap down, then the guest taps again: `resumeOnlineOrder` → `startPayment`). Its `expires_at` is counted from that moment.
- `src/server/crm-bridge/holds.ts` `commitOrderLoyalty` only sent a Sentry message for a conflict. Nothing on the order recorded it.
- The anomaly score (ADR-053) is per cashier shift, with owner-set thresholds per signal (`SIGNALS`, `shift_anomaly_threshold_changes` CHECK). A guest QR order has no shift.

## Units

1. Tests first, seen failing (7 failures on `main`): hold past 15 minutes under a 30-minute timeout, a hold moved by a payment opened later, the new message in quote, placement and the 23505 fallback, the double-use record and history line, the rules signal, and the shift attribution.
2. `voucherHoldUntil` (payment expiry + grace + 10 minutes) used at placement and by `startPayment` through `holdOrderVouchersForPayment`; `VOUCHER_HELD_MESSAGE`.
3. Migration `0065`: `order_discounts.double_used_at`. `commitOrderVouchers` returns `doubleUsed`; the bridge marks the discount and writes the history line.
4. Event signal `voucher_double_use` (30 points, no threshold), `RULES_VERSION` 4. Studio shift page lists the orders. Studio order page and order list show the words.
5. ADR-062. ADR-035 is amended.

## Definition of Done

- [x] Held while the payment waits, past 15 minutes; released when the payment ends.
- [x] A payment opened later moves the hold.
- [x] The guest message is exact, in the quote and at placement, with no 500.
- [x] A late paid order whose voucher went elsewhere stays paid, is marked, and gets one history line.
- [x] The shift it counts for is flagged; a guest order counts for the shift open then.

## Not in this PR

The rest of #145: blocker 2 (spending with `redeemRequiresVerified = false`), redaction of provider `error.message`, and the 0025 rollback note. They are a different area, and blocker 2 needs a product decision.

## Rollout

Migration `0065` is additive. Holds already written keep their 15 minutes; new ones follow the payment. A revert must keep the `0065` file (ADR-031); the old code ignores the column.

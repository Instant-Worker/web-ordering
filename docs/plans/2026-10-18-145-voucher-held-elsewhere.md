# A personal voucher another order is holding (#145, blocker 1)

## Problem

While a pay-first order waits for payment with a member's personal voucher, a second checkout is quoted the same discount and then fails with HTTP 500 when it is sent. The guest sees a discounted total and a "Coba lagi" that cannot work for as long as the first order's hold lasts. Only blocker 1 of #145 is in scope; blocker 2, the provider-message redaction and the 0025 rollback note stay open on the issue.

## Research

- `src/server/crm/vouchers.ts` `checkVoucher` refuses a personal voucher only on the `crm_vouchers` row's status (`used`, `active`, expiry). A hold (`holdVoucherForOrder`) writes only a `crm_voucher_redemptions` row with `status = 'held'`; the voucher stays `active` until `commitOrderVouchers`.
- `db/migrations/0020_crm.sql:315` — `crm_voucher_redemptions_voucher_uq ON (voucher_id) WHERE voucher_id IS NOT NULL AND status <> 'released'`. The second hold's insert hits it.
- `src/server/order/place.ts` placement `catch` maps only `orders_store_id_idempotency_key_key`; anything else is rethrown and `src/app/order/[tenantSlug]/orders/route.ts` answers 500. The issue's claims hold.
- `checkVoucher` already takes `ctx.orderId` to leave an order's own hold out of the quota counts (re-check at payment).
- Holds take a per-code advisory lock and re-run `checkVoucher` inside it, so once the check sees live redemptions the race cannot reach the insert.
- Existing tests: `tests/crm-core.test.ts` "vouchers", `tests/guest-crm-payments.test.ts` "a voucher held at checkout".

## Principles that apply

`data-security.md` D1; `testing.md` T2, T3; `CLAUDE.md` "Revalidate … immediately before creating a payment".

## Units

1. **Check live redemptions.** `checkVoucher` refuses a personal voucher with any redemption `status <> 'released'` on another order (`code: "held"`), excluding `ctx.orderId`. `placeGuestOrder` maps a 23505 on `crm_voucher_redemptions_voucher_uq` to `voucher_unavailable` as a fallback. Tests: one in each file above.

## Definition of Done

- [x] The quote for a second order shows `voucherError` and the undiscounted total.
- [x] Sending it anyway returns `voucher_unavailable` (409), never 500, and saves nothing.
- [x] The holding order's own re-check still passes; after release the voucher works again.
- [x] Tests fail on `main` and pass with the change.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/crm-core.test.ts tests/guest-crm-payments.test.ts`, then `npm run check`.

## Rollout

No migration or env var. Revert the PR to roll back.

## Plan review

- Coherence: one unit covers quote and placement.
- Feasibility: the predicate matches the unique index exactly, so check and constraint cannot disagree (an expired hold not yet swept still blocks, as the index does).
- Risk: order placement (money path). Rejection path tested at service and guest-order level.

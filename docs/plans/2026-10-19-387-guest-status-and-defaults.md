# Guest status page, counter-paid copy, new-merchant phone default, voucher hold timing (#387)

## Problem

The PM's final review of the guest ORD flows: a refunded order shows its raw status code, item notes are missing from the status page, the table bill names rounds by "#<queue number>", an order paid at the counter claims it is now going to the kitchen, new merchants require a phone number by default, and voucher holds must not run on a timer of their own.

## Research

- `src/components/ordering/OrderSuccessExperience.tsx:63`: `copy.orderStatus[order.status] ?? order.status`; `copy.orderStatus` has no `refunded` (orders allow it, `0001_initial_schema.sql:708`).
- Same file, items list: dish and options only; `PlacedOrderItem.note` is returned by `getGuestOrder` (`place.ts:535`).
- `src/server/order/table-service.ts:247`: `label: order.queueNumber ? \`#${order.queueNumber}\` : order.orderNo`, read by `copy.tableService.round`.
- `orderReceivedPaid` is shown for any `paymentStatus === "paid"`; `order.payment` is null for orders not paid online first.
- `src/server/onboarding/service.ts:100`: `merchant_settings` inserted with column defaults (`require_phone` default true). ADR-018's 2026-10-17 amendment kept it on for the WhatsApp receipt, which #368 hides.
- Vouchers: `place.ts:1173` holds for an online order until `voucherHoldUntil(payment expiry)` (ADR-062) and commits pay-at-counter / open-bill vouchers in the same transaction (`SETTLED_ON_PLACE`). `holdVoucherForOrder` (`crm/vouchers.ts:556`) defaults to `now + 15 min` when no time is given: no live caller reaches it, but it is a timer apart from the order.

## Principles that apply

`frontend.md` F3, F6; `testing.md` T1–T3; `data-security.md` (no stored setting rewritten); DEFAULTS RULE; ADR-018, ADR-062.

## Units

1. Tests first: `tests/guest-order-status-dom.test.ts`, `tests/table-service.test.ts`, `tests/onboarding.test.ts`, `tests/guest-crm-payments.test.ts`.
2. Copy and status page; table bill label; `seedMerchant`; `holdVoucherForOrder` without a default; ADR-018 amendment.

## Definition of Done

- [x] Each acceptance criterion of #387, with its test.
- [x] Review round 1: a refunded or partly refunded order keeps "Total" on its total row and its lead line says the money came back, never "bayar di kasir".

## Verification

Lint, typecheck, non-DB vitest locally; DB suites in CI.

## Rollout

No migration. Depends on #388 (merged into this branch), whose `crossCheck` change lets a merchant without `require_phone` save settings while `receipt_channel` is the default WhatsApp. Roll back by reverting.

## Plan review

One pass: making `require_phone` false at creation without #388 would leave new merchants unable to save any setting (crossCheck: WhatsApp receipt needs a phone); hence the dependency.

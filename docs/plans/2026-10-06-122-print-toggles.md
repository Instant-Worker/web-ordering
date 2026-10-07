# Print toggles and payment-method order per channel (#122)

## Problem

From the ESB versus Studio gap report, P3. A merchant wants to set, per store in Servana Studio, which papers Servana Counter prints: the Table Checker, a receipt for takeaway, a slip when a dish sells out, and sales figures at day close. Counter must follow those settings. The merchant also wants to set the order of payment methods per channel (dine in, takeaway), by drag or by accessible up/down buttons, and see Servana Order checkout show that order. Cashiers notice the papers; guests notice the checkout order.

## Research

What Counter prints today (`src/server/counter/printing.ts:21`, `PrintKind`): `receipt`, `kitchen_ticket`, `void_ticket`, `bill`, `table_qr`, `shift_report`. The server writes a `print_jobs` row and the app drives the printer (ESC/POS and vendor SDKs, `docs/COUNTER_PRINTING.md`). The "sent = printed" setting is `printers.accept_unconfirmed` (ADR-027); it changes when a job counts as printed, not what is printed.

Each requested toggle against that list:

- **Table Checker**: Counter has no such document. Kitchen tickets go to kitchen printers by route (`printing.ts:82`), receipts and bills to the receipt printer. There is no checker printer role or document. First reported as not mapping; the lead then asked for it, so unit 5 builds it on the existing printer roles.
- **Receipt for takeaway**: maps. Counter asks for the receipt with the payment that clears the bill (`src/components/counter/PaySheet.tsx:141`, `printReceipt: amount === outstanding`), and the server queues it in `payment.create` (`src/server/counter/commands.ts:228`). The order's channel is known there.
- **Print when a dish sells out**: marking a dish sold out (`src/server/counter/store-config.ts:121`, `setDishAvailability`) prints nothing, and neither does stock reaching zero. First reported as not mapping; unit 6 builds it for availability set by staff in Counter or Studio. Stock reaching zero is left out: nobody chose that change.
- **Sales info at day close**: Counter's day close (`src/server/counter/day-close.ts:13`) prints nothing and has no screen in the app (only the API). The paper Counter prints when a cashier closes is the shift report (`commands.ts:147`, laid out in `src/lib/printing/layout.ts:406`), which carries a sales section (orders, sales total, discounts, payments per method) below the cash count. **Maps to the shift report's sales section**, named as such in Studio so the label says what it controls.

Settings follow the merchant default plus per-store override pattern: one list in `src/server/settings/fields.ts:62` drives parsing, saving and both Studio forms; values are coalesced in code by `getStoreSettings` (`src/server/stores/config.ts:247`). Counter reads its config through the `effective_store_settings` view (`store-config.ts:57`); that view is being changed by other PRs, so the new values are coalesced in code instead. ADR-050 (added in review) makes that the rule: a view column can be added but never removed in place, so the view takes no new columns.

Payment methods: `store_payment_methods.sort_order` holds one order per store, used only when the store has its own list (`src/server/payments/methods.ts:83`, `src/server/order/menu.ts:231`); a store that follows the merchant shows methods by code. There is no order per channel. Servana Order gets its methods from `loadMethodOffers` (`menu.ts:216`) and shows guest payment channels in the order of first appearance (`menu.ts:262`); all virtual-account banks share one guest option. Counter's pay sheet lists cash and EDC by the same `sort_order` (`src/server/counter/payments.ts:254`).

Existing tests: `tests/store-config.test.ts` (setting fields, overrides), `tests/payments-charges.test.ts` (store method lists), `tests/order-menu.test.ts` (guest menu loader), `tests/counter-api.test.ts` (payments with receipts, shift close with report), `tests/printing.test.ts` (layouts).

## Principles that apply

- `data-security.md` D1 (scope by merchant and store, two-merchant DB test), D2 (forward-only migration 0036, additive).
- `code.md` C1, C4 (thin actions, rules in `src/server`), C5 (reuse `loadMethodOffers`, `SettingsForm`).
- `testing.md` T1, T3 (refusals: other merchant's store, unknown channel, unknown method, duplicates), T6.
- `frontend.md` F3 (drag plus up/down buttons with names, keyboard, live announcement), F4 (motion tokens, reduced motion), F5 (screenshots).

## Units

1. **Migration 0036**: `merchant_settings.print_takeaway_receipt`, `print_shift_sales` (boolean, not null, default true); the same columns nullable on `store_settings`; `store_channels.payment_method_order text[]` (null = default order). `npm run db:types`.
2. **Print settings**: a "Cetak di Servana Counter" group in `fields.ts` with the takeaway-receipt and shift-sales toggles (units 5 and 6 add two more, four in all; merchant default, store override, shown by the existing forms). Counter's `getStoreConfig` returns `printing` coalesced in code. `payment.create` skips the receipt for a takeaway order when the toggle is off and says so (`printSkipped`); `PaySheet` shows that. The shift report document carries `salesInfo`; the layout leaves out the sales section when it is false. Tests: fields, store-config coalescing with two merchants, counter-api receipt and shift report, layout.
3. **Payment order per channel**: `src/server/stores/payment-order.ts` with `applyMethodOrder` (pure) and `saveChannelMethodOrder` (store access, channel exists, known codes, no duplicates). `loadMethodOffers` applies the channel's order (one query, minimal change in the risky path). Studio payments page: a per-store, per-channel list with drag handle and up/down buttons, save and reset. Tests: pure ordering, DB save/refusals with two merchants, `loadMethodOffers` order.
4. **Evidence**: screenshots at 390 px and desktop, manual-test log.
5. **Table Checker** (added after the first review): `print_table_checker` (merchant default false, store override) in migration 0036 and `fields.ts`. A `table_checker` document (table, order and queue number, customer, time, every line with options, order note, no prices). The first `print.kitchen` that sends items of a table order queues one on the receipt printer (the device's own, else one no device holds, else any); no new printer role. An advisory lock per order and a check for an earlier non-reprint job make it once per order. `print.document` `table_checker` reprints it; the Orders screen shows "Cetak ulang Table Checker" for table orders when the store prints them.
6. **Sold-out notice**: `print_sold_out` (default false). `queueAvailabilityNotices` in `src/server/counter/printing.ts`, called by Counter's `setDishAvailability` (online only) and Studio's `saveDishStorePrices`, queues an `availability_notice` (HABIS or TERSEDIA LAGI, dish, store, channels when not all, time, who and where) on each kitchen printer, else the receipt printer. Only channels whose availability changed count. Tests: layouts, toggle on and off, once per order, unchanged saves, another merchant's store.

## Definition of Done

- [x] Studio, per store and as merchant default: toggles for the takeaway receipt and for sales info on the shift report; Counter follows them (no automatic takeaway receipt when off; shift report without sales section when off).
- [x] Table Checker: off by default; when on, one per table order with its first kitchen send, reprint from the Orders screen.
- [x] Sold-out notice: off by default; when on, Counter or Studio marking a dish sold out or back prints a notice at the store's kitchen, nothing when nothing changed.
- [x] Studio: payment-method order per store and channel, by drag or by up/down buttons with accessible names; Servana Order checkout shows that order.
- [x] Tests above exist and fail without the change.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`, `npm run build`. Playwright screenshots of the Studio store settings, the Studio payments page, Servana Order checkout on both orders, and Counter's pay sheet.

## Rollout

Migration 0036 is additive (new columns with defaults or null), safe while the previous version serves. Defaults keep today's behaviour (receipt for takeaway on, sales on the shift report on, Table Checker and sold-out notice off, default method order). The `print_jobs` type check gains `table_checker` and `availability_notice`. No env vars. Roll back by reverting the PR; the columns stay unused.

## Plan review

- Coherence: units 2 and 3 cover the two acceptance criteria; units 5 and 6 build the two toggles first reported as unmapped, after the lead asked for them.
- Feasibility: `SettingsForm` renders any new bool field for merchant and store; `loadMethodOffers` is the single source for the guest list, so Studio lists methods through it and the label and the guest page share one predicate.
- Rules: no payment state changes; the order only sorts methods that are already offered. The receipt skip is server-side so an older Counter build follows it too; a manual reprint from the orders screen still works, since the toggle is about the automatic receipt.
- Risk: touches `src/server/order/menu.ts` (one query and a sort) and a migration; tests cover refusals.

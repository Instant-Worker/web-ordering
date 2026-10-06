# Promotions and special prices per period (#110)

## Problem

ESB gap P2-8/9: Nostro runs promos on ESB (bill discounts, dish discounts, a special price for a period, buy X get Y, a free dish above a spend) and Servana has none. The owner wants them now, although `docs/PRODUCT.md:43` lists promotions as a first-release non-goal. When this is done, a merchant sets up a promo in Servana Studio, a guest sees it on the menu and pays the discounted total in Servana Order, the order carries the discount to ESB, and a promo with a quota cannot be used more times than its quota allows, even when guests check out at the same moment.

## Research

What the code does today:

- **Schema.** `promotions` and `promotion_stores` exist with no code using them (`db/migrations/0001_initial_schema.sql:617-640`): `type IN ('percent','amount','free_item')`, `value`, `max_discount`, `min_spend`, `channels text[]`, `starts_at`/`ends_at timestamptz NOT NULL`, `usage_limit`, `per_customer_limit`, `is_active`, `code`. No days of week, time window, member flag, target dishes or buy/get quantities. `order_discounts` (`0001:775-787`) holds `promotion_id`, `name`, `amount >= 0`, and a check that a row is a promo or a staff discount; it has no line reference and no snapshot. `grep promotion src` finds only `src/server/db/types.ts`.
- **Pricing.** `computeOrderTotals` (`src/server/pricing/order-pricing.ts:112-183`) takes one bill-level `discount`, capped at the subtotal (`:124`), shares it across lines by value for tax-exempt categories (`:134-135`), and lets each charge rule's `base` decide whether it is charged before or after the discount (`:137-139`). Percentages are BigInt thousandths (`rateToMilli`, `divide`), never floats.
- **Guest orders.** `prepareGuestOrder` (`src/server/order/place.ts:483-552`) re-reads the menu, builds lines with Counter's `buildOrderLines`, and prices with `discount: 0` (`:534-539`). Quote and placement share it (`:650-660`, `:728`), and placement refuses a total different from `expectedGrandTotal` with `price_changed` and the new quote (`:729-734`). `resumeOnlineOrder` reprices before opening a new payment (`:667-705`). `paymentItems` sends lines, charges and rounding to the gateway and the adapter falls back to one line when they do not add up (`:588-609`, `src/server/payments/midtrans/adapter.ts:104-115`; negative unit prices are allowed, `src/lib/integrations/payment-provider.ts:14`). Orders are written in one transaction with `retryOnDeadlock` (`:748-814`). Online orders stay `pending_payment`; expiry sets `expired`, a gateway cancel sets `cancelled` (`src/server/payments/online.ts:415-427`), and a late settlement can revive them (`:357-385`).
- **Counter.** Staff discounts go to `order_discounts` with `applied_by` (`src/server/counter/orders.ts:447-460`, `:679-704`); `repriceOrder` sums every `order_discounts.amount` as one bill discount (`:509-531`).
- **POS.** `loadOrderSubmission` sends `discountTotal` only (`src/server/pos/jobs.ts:242`), and `toEsbOrder` maps it to `discount` (`src/server/pos/esb/adapter.ts:75`); every ESB field name is an assumption (`adapter.ts:17-20`).
- **CRM.** Vouchers (`src/server/crm/vouchers.ts`) are not redeemed in Servana Order: no file under `src/server/order` or `src/app/order` mentions them. A member is an active `crm_customers` row found by a phone `crm_identities` row (`src/server/crm/customers.ts:46-53`). Guest checkout collects an unverified phone (`place.ts:140-146`).
- **Studio.** Sections are added in `src/app/admin/(app)/m/[merchant]/layout.tsx:22-35` by permission. Charges use `charge.config` and refuse store-limited staff for merchant-wide rules (`src/server/charges/rules.ts:418-422`). New permissions are granted to existing Owner roles in their migration (`0020_crm.sql:574-587`).
- **Tests.** `tests/order-pricing.test.ts` (pure totals), `tests/guest-orders.test.ts` (placement on the Nostro seed), `tests/esb-adapter.test.ts`, `tests/pos-jobs.test.ts`, `tests/counter-api.test.ts`.

Claims in the issue: the tables exist with no UI (held); CRM vouchers exist (held, but they are not used by guest checkout, so there is no voucher redemption to stack with yet).

## Principles that apply

- `data-security.md` D1 (every query by `merchant_id`, two-merchant tests), D2 (additive 0034), D3 (integer rupiah, BigInt percentages), D5 (no double redemption on retries), D7 (no invented ESB fields; the mapping onto existing ones is marked as an assumption).
- `testing.md` T1, T3 (failure paths: expired promo, quota race, per-customer limit, bad input), T4 (guard test seen failing), T5 (Nostro menu).
- `code.md` C1, C3, C4 (thin actions, logic in `src/server/promotions`), C5 (reuse `divide`, `localClock`, `computeOrderTotals`).
- `frontend.md` F2–F6; `CLAUDE.md` ordering rules (revalidate right before payment; never trust the browser).

## Rules (ADR-044)

- **Kinds.** `bill_discount` (Rp or % of the order, % capped by `max_discount`); `dish_discount` (Rp or % off each unit of chosen dishes or categories); `special_price` (chosen dishes sell at a fixed price); `buy_x_get_y` (buy X of the chosen dishes, get Y of them, or of one reward dish, at a % off, 100 = free; the cheapest units are the discounted ones); `free_item` (one or more units of a reward dish free when the rest of the order reaches the minimum).
- **What a dish promo discounts.** The dish's own unit price; customizations are charged in full.
- **Conditions.** Active; local date within `starts_on`..`ends_on` (inclusive); local day of week; local time in `[time_start, time_end)`; store (none listed = every store); channel (none = every channel); minimum subtotal (the cart before any discount; for `free_item`, without the free units); member only (the phone given at checkout belongs to an active CRM member, no OTP); per-customer limit (needs a phone; counted on `orders.customer_phone`); total quota. Local means the store's timezone (`stores.timezone`), so a WITA store's promo starts at 00:00 WITA.
- **Stacking.** Each dish line takes at most one dish-level promo. Dish-level promos are chosen greedily, the biggest saving first (ties: name, then id). At most one bill discount, the biggest, computed on the total after dish promos. CRM vouchers are not redeemable in Servana Order yet; when they are, a voucher counts as the bill discount. Counter's manual discounts are added on top, as today.
- **Charges and tax.** Promo amounts go into `computeOrderTotals` as discounts, so each charge's `base` (subtotal / after discount / running total) decides, as it does for Counter discounts. A dish promo is attributed to its line for tax-exempt categories; the bill discount is shared by value.
- **Rounding.** Percent discounts round down to whole rupiah per promo; fixed amounts are exact.
- **Usage.** A promo is used by an order holding its `order_discounts` row while the order is not `cancelled` or `expired`. Placement locks each applied promo row (`FOR UPDATE`, in id order) and recounts inside the order transaction; if the quota or the guest's limit is gone, the order is not saved and the guest gets `price_changed` with the new total. A late payment that revives an expired order keeps its discount even if the quota was reused meanwhile (at most one use over per revival); the guest already paid that price.

## Units

1. **Schema (0034) and ADR-044.** Additive columns on `promotions` (`kind`, `starts_on`, `ends_on`, `days_of_week`, `time_start`, `time_end`, `member_only`, `buy_qty`, `get_qty`, `reward_dish_id`, timestamps; `type` widened with `fixed_price`; `starts_at`/`ends_at` copied to `starts_on`/`ends_on` in the merchant's first store's timezone, then made nullable; `is_active` kept; rows with a `code` never auto-apply), `promotion_targets` (dish or category per promo), `order_discounts.order_item_id` and `promotion_snapshot`, an index on `order_discounts.promotion_id`, permission `promotion.manage` for Owner roles. `npm run db:types`. Test: `tests/db-migrations.test.ts` applies it; `tests/migration-0034.test.ts` checks the backfill on rows inserted before it.
2. **Engine.** `src/server/promotions/engine.ts`, pure: `eligible()`, `applyPromotions()`, `menuBadges()`. `computeOrderTotals` gains per-line discounts. Tests: `tests/promotions-engine.test.ts` (each kind, every condition edge in WIB and WITA, min spend at the threshold, cap, rounding, stacking) and `tests/order-pricing.test.ts` (line discounts with exempt categories, unchanged results without them).
3. **Server integration.** `src/server/promotions/runtime.ts` loads a store's live promos, usage and membership (scoped by merchant). `prepareGuestOrder` applies them; the quote returns `discounts`; placement writes `order_discounts` with snapshot and line, locks and recounts usage; `resumeOnlineOrder` excludes its own order from the count; `paymentItems` adds negative discount lines; `getGuestOrder` returns discounts; `repriceOrder` keeps line discounts on their lines; POS submission and `toEsbOrder` carry discounts in existing fields only: net item prices, the order-level `discount`, and the order note (no invented ESB fields). Tests: `tests/promotions-orders.test.ts` (DB: quote = placement, expiry between quote and placement, quota and per-customer limit with concurrent orders, member-only, two merchants, cancelled/expired orders release usage, charges after discount), `tests/esb-adapter.test.ts`.
4. **Studio.** `src/server/promotions/admin.ts` (validation, CRUD, stats, merchant-scoped), `/admin/m/<merchant>/promotions` list with Semua/Aktif/Terjadwal/Selesai chips, create/edit form per kind with help text and examples, active toggle, usage per promo. Tests: `tests/promotions-admin.test.ts` (validation, two merchants, store-limited staff refused).
5. **Servana Order.** Quote with optional phone; cart and checkout show each promo and "Hemat Rp…"; menu cards and the dish sheet show a promo badge, and a special price with the original struck through, only for promos with no condition the menu cannot know (member, per-customer limit, minimum). ID/EN copy.

Split points for stacked PRs: units 1–3 (engine and server), unit 4 (Studio), unit 5 (guest UI).

## Definition of Done

- [ ] Each kind discounts as the rules above, in integer rupiah, checked by unit tests.
- [ ] Quote and placement recompute promos from the database; a promo that ended between cart and payment gives `price_changed` and no order.
- [ ] Two concurrent orders for the last quota: one gets the promo, the other `price_changed`; same for the per-customer limit.
- [ ] `order_discounts` rows carry promo id, amount, line and snapshot; the ESB payload reflects them in net item prices, `discount` and the note, and its totals equal what the guest paid.
- [ ] Studio lists, filters, creates, edits and toggles promos with usage; another merchant's promo is never visible or editable.
- [ ] Guest cart and checkout show the server's discounts; the menu shows badges and special prices only for promos the server will apply.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`, `npm run build`; Playwright screenshots in `/mnt/project-files/servana-gap/promo/` (Studio desktop and 390px, guest cart and checkout at 390px) with `manual-test.md`.

## Rollout

Migration 0034 runs on start; it is additive and the previous app version does not read the new columns. No env var. Owners get `promotion.manage`; other roles need it added in Studio > Staf. Nothing changes for merchants until they create a promo. Roll back by reverting the PR; the columns stay.

## Plan review

- Coherence: units 1–3 alone already give a correct engine and placement; 4 and 5 only add ways to create and see promos.
- Feasibility: `computeOrderTotals` keeps its result for callers without line discounts, so Counter is unchanged except `repriceOrder`.
- Rules: the price check before payment stays in `prepareGuestOrder`, which every path (quote, placement, resume) calls; payment status is untouched.
- Risk: money, order and POS paths, so failure paths (expiry, quota race, limit race, two merchants, rounding) are tested and the owner signs off. Found in review: a resumed online order would count its own promo use against the quota, so the recount excludes that order.
- Known limits, stated in ADR-044: member recognised by an unverified phone; Counter does not apply promos (cashier discounts stay manual); a promo's minimum is checked on the cart before discounts.

# Manager PIN for an over-limit discount on a new Counter order (#281)

## Problem

At Counter, a discount over the store's PIN limit (default 20%, PM rule) typed into a new order is refused with "Diskon di atas N% perlu PIN manajer. Buat pesanan dulu, lalu tambahkan diskonnya." The cashier has to create the order first and then add the discount again to get the PIN sheet. The issue asks for the PIN in the same step, keeping ADR-057's guarantees: used once, same cashier and device, exactly the amount or percent, online only. When this is done, the cashier taps "Bayar" or "Simpan, bayar nanti" with a 50% discount in the cart, the manager types their PIN, and the order is made with the discount.

## Research

- The refusal: `createOrder`, `if (discount > 0 && !ctx.offline)` (`src/server/counter/orders.ts:436-446` on main at 4087a3f). Offline it is skipped, so the holder acts in their own name (ADR-057).
- `createOrder` requires `order.discount` for any discount on a new order (`orders.ts:355`). Existing orders also accept an approval from a cashier without it (`applyDiscount`, `orders.ts:870`).
- The approval is bound to an order row: `manager_approvals.order_id uuid NOT NULL REFERENCES orders(id)` (`db/migrations/0047_manager_pin_refund_waste.sql:18-34`). `requestApproval` loads that order and fails `not_found` without it (`src/server/counter/approvals.ts:144-156`). `manager_pin_attempts.order_id` is nullable.
- `authorize` (`approvals.ts:273-316`) locks the row `FOR UPDATE`, checks device, store, cashier, order, action, `used_at`, `expires_at` and `payload.match`, then sets `used_at`.
- The order id comes from the client (`CreateOrderInput.id`). Each command runs in one transaction with its `counter_commands` row, and a replay returns the stored answer (`src/server/counter/commands.ts:466-530`). A second command id for the same order id gets `conflict` ("Id pesanan sudah dipakai", `orders.ts:360`).
- The approval log reads `manager_approvals` inner-joined to `orders` (`src/server/reports/approvals.ts:80-81`), so an approval with no order would be hidden.
- Counter web app: `PosScreen.placeOrder` sends `POST orders` once per cart signature with a fixed idempotency key (`src/components/counter/PosScreen.tsx:142-190`). The PIN sheet is `useApproval` in `ApprovalSheet.tsx`.
- Existing tests: `tests/manager-pin.test.ts`, `tests/void-events.test.ts` ("refuses an over-limit discount typed into a new order…"), `tests/approval-log.test.ts`.

## Decision

The first option in the issue: an approval tied to the client-made order id before the order exists. It binds the approval to exactly one order, so no extra rule is needed, and `createOrder` spends it in the same transaction. Defaults I chose as the conservative reading, stated in the PR:

- Only a holder of `order.discount` can use it on a new order. That is today's rule for a new order's discount; a cashier without the permission still adds the discount after the order exists.
- One approval covers one discount. An over-limit order with several manual discounts is refused (`one_discount_per_approval`). The app always sends one.
- Offline nothing changes: the holder acts in their own name, and an approval sent along offline is left unused.

## Principles that apply

- `data-security.md`: every query scopes by merchant, store and device. The migration is forward-only (`0073`); its CHECK keeps `order_id` and `new_order_id` consistent.
- `testing.md` T1/T2/T3: refusal, replay, wrong amount, wrong order id, wrong cashier, expiry and offline paths are tested.
- `code.md` C4/C5: the rules live in `src/server/counter`, and `authorize` is reused with one option.
- `frontend.md` F1/F3: no new screen. The existing "Butuh izin manajer" sheet opens from the cart.
- ADR process: ADR-070, and ADR-057's discount-limit line amended.

## Units

1. **Schema**: `0073_manager_approval_new_order.sql` adds `new_order_id`, makes `order_id` nullable and adds the CHECK. `npm run db:types`.
2. **Server**:
   - `requestApproval` accepts `newOrder`.
   - `authorize` gains `{ newOrder }`.
   - `createOrder` uses it and calls `attachNewOrderApproval` after the order row exists.
   - The HTTP body and the command parser take `newOrder` and `approvalId`.
   - Test: `tests/counter-new-order-discount.test.ts`.
3. **Log**: `readApprovals` left-joins orders. `ApprovalLog` shows "Pesanan baru" with no order. Test: `tests/approval-log.test.ts`, "lists a discount approved for a new order that was never sent".
4. **Counter app**: `PosScreen.placeOrder` opens the PIN sheet on `approval_required` for a discount, then sends the same order (same id and idempotency key) with `approvalId`.
5. **Docs**: `docs/COUNTER_API.md`, ADR-070.

## Definition of Done

- [x] An over-limit discount on a new order goes through with a valid approval ("takes the discount with a manager's PIN in the same step…").
- [x] Without an approval it is refused with `approval_required` ("without an approval, refuses…").
- [x] A replayed command does not use the approval a second time (same test: `idempotent-replayed`, `used_at` unchanged, one discount row).
- [x] The approval is refused for another amount or percent, another order id, another cashier, and after 5 minutes (same test; "matches an amount discount… expired").
- [x] The approval is refused for a different basket than the manager saw, and stays unused ("refuses the approval for a bigger basket…", review 5568534972).
- [x] An over-limit order with two manual discounts says to add the second after ("refuses an over-limit order with two manual discounts…").
- [x] Offline, nothing is spent ("offline, a holder still acts…").
- [x] The new tests fail on main (3 of the first 6 with main's `orders.ts`; the others assert refusals main also gives).

## Verification

- `npm run lint`, `npm run typecheck`, `npx vitest run`.
- On a disposable local PostgreSQL 16: `tests/counter-new-order-discount.test.ts`, `tests/approval-log.test.ts`, `tests/manager-pin.test.ts`, `tests/void-events.test.ts`.

## Rollout

Migration `0073` runs on start before the new code serves (ADR-031). It is additive: the previous version always writes `order_id`. Roll back by reverting the PR. The migration stays, since it is never edited or reverted, and the old code ignores the new column.

## Review 5568534972

- Blocker: bound to the percent, not the basket. The app now sends the cart subtotal with `POST approvals`, it is stored in `payload.subtotal`, and `createOrder` refuses any other basket.
- `one_discount_per_approval` now says what to do (send with one, add the next on the order) and has a test.
- `NOT VALID` on the CHECK.

## Plan review

One pass. A first draft used an approval with no order, spent by amount alone. That approval could be used on any new order by the same cashier within 5 minutes, so it was dropped for the order-id binding. The log's inner join would have hidden unsent approvals, so unit 3 was added.

## Follow-up: review 5569111992 (#401)

One minor and two nits from Hermes' approval of #371, fixed in a follow-up PR from main:

1. **A price change after the PIN looped the till.**
   - `createOrder` checked the approval before the totals, so a price that moved between the PIN and the send answered `approval_basket_changed`.
   - `PosScreen` repriced the cart only on `price_changed` and `unavailable`. On this refusal it kept the stale cart, and each new send asked for another PIN until the snapshot poll caught up.
   - Fix: the price check now runs before the approval. `staleCartMessage` (`src/lib/counter/api.ts`) treats `approval_basket_changed` as a stale cart too, so the till refreshes and reprices before the next PIN.
2. **`docs/COUNTER_API.md`.** The command's refusals now name `approval_basket_changed`, and say that `price_changed` comes first.
3. **Retention.** ADR-070 now says an unspent new-order approval is kept as the record of a PIN given. Any retention period is an owner decision.

Tests:
- `tests/counter-new-order-discount.test.ts`, "answers price_changed, not approval_basket_changed, when a price moves after the PIN, and leaves the approval unused". It fails before the fix with 403.
- `tests/counter-client.test.ts`, `staleCartMessage`.

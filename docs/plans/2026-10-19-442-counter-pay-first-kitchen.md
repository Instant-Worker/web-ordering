# A guest order paid at the counter reaches the kitchen once it is paid (#442)

## Problem

PM decision R-ORD-5-04 (QA round 2). A guest order paid per order at the counter is the channel `pay_at_counter`, or `pay_per_order` falling back to the counter without a gateway. It must reach the kitchen only when Counter has it paid in full, as Counter's own board already asks for the money first (R-CTR-7-04, `needsPayment` in `src/lib/counter/board.ts:26`). At that moment it gets its kitchen tickets, its stock and recipe deduction, and its ESB job. Table bills, test orders and Rp0 orders still go to the kitchen when sent. The PIN-free correction window (#301, #363) counts from when the items reach the kitchen. The cashier notices it on the board and the kitchen printer; the owner notices it in stock and ESB.

## Research

- `src/server/order/place.ts:1397-1405` (main 6f95a8d): inside the placement transaction, a non-online order returns early only when it is a test order. Every other order, pay-at-counter included, runs `recordGuestSaleStock` (`:1400`), `takeOrderIngredients` (`:1402`), `recomputeTableSession` for a bill and `enqueueOrderPush` (`:1405`). After commit, `queueKitchenTicketsForOrder` (`:1446-1450`) queues the kitchen tickets of every non-online order. The PM's line numbers (1415-1420, 1470-1474) refer to the same two blocks on an older head.
- Counter settles an order when a payment brings what it keeps to the total: `takePayment` → `settle` (`src/server/counter/payments.ts:155`, `:258`), and the counter QRIS path (`src/server/counter/qris.ts:504`) calls the same `settle`. `settle` already releases an order whose online payment the counter took over (`status = pending_payment`): `placed`, `takeOrderStock`, `printKitchenTickets` (`:273-279`). It always calls `takeOrderIngredients` (idempotent per item, `src/server/costing/deduction.ts:27`) and `enqueueOrderPush` (idempotent per order, `src/server/pos/jobs.ts:92`). `takeOrderStock` (`src/server/payments/settlement.ts:74`) is not idempotent, so the release needs a claim.
- A second payment on a settled order is refused ("Tagihan ini sudah lunas", `payments.ts:124`) under the order lock; a replay of the same payment id is refused by its idempotency key. A double `settle` call can still happen in code (a QRIS confirmation and a status check racing), so the release must be safe on its own.
- Scheduled orders already have a hold: `kitchen_release_at` / `kitchen_released_at` (migration 0033), released by `releaseScheduledKitchenTickets` (`src/server/counter/printing.ts:382`), which takes any order with `payment_status` in `PUSHABLE_PAYMENT`, `pay_at_counter` included. Its CHECK constraint ties `kitchen_release_at` to `scheduled_at`, so it cannot express "until paid". A scheduled pay-at-counter order would be released by the tick unpaid.
- The correction window: `correctionWindowEnd` (`src/server/counter/voids.ts:75`) is `held` for a scheduled order until released, then 2 minutes from `kitchen_released_at`; otherwise 2 minutes from `placed_at`. Callers read the order with `selectAll` (`lockOrder`, `orders.ts:734`) or an explicit select (`orders.ts:1146`).
- Counter's kitchen list (`src/server/counter/kitchen.ts:108`) lists every placed order's queued items.
- Counter's own orders also use `payment_status = pay_at_counter` (`orders.ts:515`) and are out of scope, so "held" cannot be derived from the payment status. A flag is needed: migration `0076` (number given by the coordinator), `orders.kitchen_awaits_payment`.
- Existing tests that assert kitchen, stock or push at placement of a pay-at-counter guest order: `tests/guest-orders.test.ts` ("saves a takeaway order ... sends it to the kitchen once and records stock", "returns the same order ... prints it once", the order-mode ticket test), `tests/preorder-orders.test.ts` (every takeaway case), `tests/payment-fallback.test.ts` (case 1). They change with this rule.

## Principles that apply

- `CLAUDE.md` ordering rules: nothing reaches ESB before the payment for these orders; idempotent push.
- `data-security.md` D2 (forward-only migration, safe with the previous version serving), D5 (no double release), D9 (default false: existing orders unchanged).
- `testing.md` T1, T3 (double settle, partial payment, tick), T4 (window guard), T6.
- `code.md` C4, C5 (reuse `settle`'s release; one claim), C6.

## Units

1. **Tests first.** New DB suite `tests/counter-pay-first-kitchen.test.ts` (Counter API through `handleCounterRequest`, like `payment-fallback.test.ts`): held at placement; partial payment releases nothing; the settling payment releases tickets, stock, ingredients and one ESB job; a second `settle` is a no-op; table bill, test and Rp0 orders go straight; a scheduled one, paid, waits for its release time; the tick never releases an unpaid held order; the order view's `pinFree` is open-ended while held and 2 minutes from the payment after. `tests/void-window.test.ts` (non-DB): held and released cases. Existing tests above updated to the rule.
2. **Migration `0076`** `orders.kitchen_awaits_payment boolean NOT NULL DEFAULT false`; `npm run db:types`.
3. **Placement.** `place.ts`: a non-online, non-bill, non-test order with a total above 0 is saved with the flag and takes no stock, ingredients or push; no kitchen tickets after commit.
4. **Release on settle.** `releaseAwaitingKitchen` in `src/server/counter/payments.ts`, called by `settle`: one `UPDATE ... WHERE kitchen_awaits_payment RETURNING` claim, then stock, ingredients, kitchen tickets, push. `kitchen_released_at` is stamped with the payment time unless the order is scheduled, whose release stays with the tick.
5. **Guards.** `releaseScheduledKitchenTickets` skips held orders; `enqueueOrderPush` and `pushBlocker` refuse a held order; `kitchenTickets` queues nothing for a held order except a cashier's reprint; Counter's kitchen list leaves held orders out; `correctionWindowEnd` is `held` while the flag is set and runs from `kitchen_released_at` after.
6. **Docs.** ADR-028 amended (DECISIONS.md), ADR-057's window paragraph, `docs/COUNTER_API.md` if the order view changes.

## Definition of Done

- [x] Placing a pay-at-counter guest order queues no kitchen ticket, takes no stock or ingredients, queues no ESB job.
- [x] A partial payment releases nothing; the settling payment releases everything once.
- [x] A double settle is a no-op.
- [x] Table bill, test and Rp0 guest orders go to the kitchen when sent.
- [x] A scheduled one, once paid, waits for its release; the tick never releases an unpaid held order.
- [x] The correction window is held until payment, then 2 minutes from the release.
- [x] ADR amended.
- [x] The guest's checkout copy no longer says the order goes straight to the kitchen (`payAtCounterBody`, id and en, and the pickup variant).

## Verification

`npm run lint`, `npx tsc --noEmit`, `tests/void-window.test.ts` and the other non-DB suites locally. DB suites in CI only (`TEST_DATABASE_URL`). `src/server/db/types.ts` regenerated with `npm run db:types` against a throwaway local PostgreSQL migrated from `db/migrations`.

## Rollout

Migration `0076` is additive, default false; the previous app version ignores the column and keeps sending orders to the kitchen at placement during the deploy. Orders placed before the deploy are not held. Rollback: revert the PR; held orders still waiting then have the flag set and nothing reads it, so the cashier must print their tickets by hand ("Cetak ulang dapur") after taking payment. The migration file stays (ADR-031).

## Follow-up: stock warning before payment (PM, option A)

The PM chose option A: stock is not held while the order waits. When the cashier opens "Terima bayar" on a waiting order whose stock ran short meanwhile, the pay sheet says "Stok <item> sudah habis. Tawarkan ganti atau batalkan item dulu." and the payment still goes on. The server returns the short dishes on the order view (`stockShort`, `stockShortNames` in `src/server/counter/orders.ts`, placement's `shortStock` rule); the pay sheet shows them as a status line (`PayWarning`, `stockShortWarning`). Tests: the DB suite's "warns before payment" case and `tests/pay-sheet-stock-warning-dom.test.ts`.

- [x] A waiting order whose stock ran short shows the warning, and the payment is still taken.

## Review of #454

- Major (Hermes): a held order a comp or a void leaves with nothing to pay was never released, since a payment is refused once nothing is outstanding. `releaseIfNothingDue` (`counter/nothing-due.ts`, its own module so `orders.ts` does not import `payments.ts`) runs after the reprice of a void, a discount and a discount removal: payments covering the total settle it; Rp0 with nothing paid releases it unpaid. DB tests: a 100% comp, and a part payment followed by a void of the rest.
- Minor: the pay sheet keeps the stock warning through a split.

## Plan review

- Coherence: units 3-5 give the hold and the single release; unit 1 proves each path, unit 6 records the decision.
- Feasibility: `settle` is the only place Counter marks an order paid in full (cash, EDC, counter QRIS); a guest order on a table bill is never held, so the session branch is unaffected.
- Rules: the ESB push stays behind payment for these orders, which is stricter than the `pay_at_counter` exception in `CLAUDE.md`, as the PM asked.
- Risk: stock is no longer reserved by the order while it waits; `checkStock` at placement still refuses what is sold out, and the deduction at payment never refuses (the guest paid), as for an online order. Stated in the ADR. A cashier's manual "Cetak ulang dapur" still prints a held order: it is a person's explicit call.
- Not changed: Counter's own orders keep printing when rung up. The PM's decision names guest orders.

# Rp0 and payment edge cases (#534, #547, #556)

One bundle, one goal: an order with nothing to pay is treated as such everywhere, and the payment edges around it are correct. It covers #534, #547 and #556. QA's N-1 in #556 (an Rp0 round of a mixed bill reaching ESB before the whole bill is paid) waits for the owner and is not part of this plan.

## Problem

Three places decide on their own whether an order owes nothing (#534). Each decides a little differently, so an Rp0 order still reads as "bayar di kasir" or "belum dibayar" at checkout, on Counter's order sheet and in Studio's Ringkasan. An Rp0 table-bill order closed without payment shows "Lunas Rp0" to the guest (#556 N-2). An Rp0 cart at a store paid online first gets a 500 and leaves an orphan `pending_payment` order behind (#547). Two smaller items are bundled in. A reprint of a cancelled order that still carries the wait-for-payment flag answers "Terima bayar dulu" (#534). Closing an Rp0 bill can mark it paid with only `table.manage` (#556). Also: two comments are stale (#556), and Studio › Pembayaran scrolls sideways at 390 px (#547). Guests, cashiers and the owner reading Ringkasan notice the fix.

## Research

- **Three copies of the rule (#534.1).** Each one holds:
  - `src/components/ordering/OrderSuccessExperience.tsx:89` computes `nothingDue` in the browser, for `pay_at_counter` only.
  - `src/server/order/place.ts:1404` uses `totals.grandTotal > 0` for `awaitsPayment`.
  - `src/lib/counter/board.ts:27` has `needsPayment` (`grandTotal > 0`).
  - `src/server/counter/nothing-due.ts:35` adds a fourth copy (`grand_total === 0`) for releases after a comp.
- **Rp0 still owed on screen (#534.2).**
  - Checkout's payment block comes from `PaymentIntro` (`src/components/ordering/OrderControls.tsx:37-47`), keyed only on the channel's payment (`CheckoutExperience.tsx:217`, `:469-487`). The quote (`GuestQuote`, `place.ts:590-618`) has no field for "nothing to pay".
  - Counter's sheet and list show `PAYMENT_STATUS[paymentStatus]` (`src/components/counter/format.ts:51-59`, `OrdersScreen.tsx:186`, `:437`, `OrderBoard.tsx:157`), so an Rp0 `pay_at_counter` order reads "Bayar di kasir".
  - Ringkasan's `unpaidOrders` (`src/server/reports/performance.ts:225-230`) and Laporan's "belum dibayar" use `AWAITING_PAYMENT` (`src/server/reports/sales.ts:51`), which ignores the total.
  - All of these hold.
- **Reprint check order (#534.3).** `kitchenTickets` (`src/server/counter/printing.ts:427-433`) throws `awaits_payment` on the flag alone. No status check exists on the reprint path at all, so a cancelled or expired order that still has the flag is sent to "Terima bayar dulu". Holds, slightly reworded: the status check does not come later, it is missing.
- **Rp0 online (#547.1).** `prepareGuestOrder` (`place.ts:744`) sets `online` from the channel's timing alone. `placeNewGuestOrder` saves `pending_payment` and then calls `openPayment` (`place.ts:1550`) after the commit. `startPayment` inserts an Rp0 payment, `payments_amount_check` refuses it, and the order is left behind. Holds.
  - A gateway failure on a non-zero order also leaves `pending_payment`, but by design: the guest retries with the same key (`resumeOnlineOrder`), and the payment sweep expires it. That stays out of scope.
- **Studio refund table (#547.2).** `payments/page.tsx:130` puts a 7-column table in `.studio-stock-history-wrap` (`overflow-x: auto`, `studio.css:4827`). The page still widens to 533 px, so the table's minimum width escapes its card. Holds, per QA's measurement. There is no local browser here to re-measure.
- **#556.1.** `place.ts:1518-1519` says a table-bill order "queues nothing". Since #536, `posPaid` sends Rp0 bill rounds. Holds.
- **#556.2.** The `closeTableSession` doc comment (`src/server/counter/tables.ts:191-194`) lists three outcomes and leaves out settle-then-close. Holds.
- **#556.3.** `closeTableSession` requires only `table.manage` (`tables.ts:196`) and may call `settle` (`tables.ts:217`). `takePayment` requires `payment.take` (`payments.ts:83`). Holds.
- **#556.4 (N-2).** For an Rp0 bill closed by `settle`, the order becomes `paid` with no payment row. The page then shows `orderPaidAtCounter` with `billLabel.paid` ("Lunas"). Holds.
- **Existing tests:**
  - `tests/guest-order-status-dom.test.ts` (DOM): the status page.
  - `tests/counter-board.test.ts` (unit): the board.
  - `tests/counter-pay-first-kitchen.test.ts` (DB): reprints, Rp0 bills and table close.
  - `tests/midtrans-payments.test.ts` (DB): online orders.
  - `tests/report-performance.test.ts` (DB): `unpaidOrders`.
  - `tests/checkout-mode.test.ts` and `tests/guest-checkout-copy.test.ts` (unit).

## Principles that apply

- `general.md`: G1, G2, G3.
- `code.md`:
  - C4: rules live in `src/server` or pure `src/lib`, not in components.
  - C5: one helper for the rule.
  - C6: comments explain why.
- `testing.md`:
  - T1, T2: every bug starts with a failing test.
  - T3: payment and ESB failure paths. Rp0 online makes no payment and is pushed once. A missing permission is refused.
  - T6: DB suites run in CI.
- `data-security.md`:
  - D1: scoped queries stay scoped.
  - D3: integer rupiah.
  - D4: no order becomes `paid` from the browser. Rp0 online is saved as `pay_at_counter` with nothing due, never marked `paid`.
  - D5: idempotency key unchanged.
- `frontend.md`:
  - F1: ui-ux-pro-max for the checkout and status copy, no-ai-slop for the copy.
  - F3: accessible names unchanged.
  - F5: phone-width screenshots. QA's smoke supplies them, since this container has no browser.
- `CLAUDE.md` ordering rules:
  - ESB only once fully paid: an Rp0 order is paid in full, through `posPaid`.
  - Payment state never comes from the browser.

## Units

Commits go per issue, test first.

**#534**

1. **One rule for "nothing to pay".**
   - New pure `src/lib/ordering/nothing-due.ts`. `nothingDue({ grandTotal, paymentStatus })` is true for a total of Rp0 that is `pay_at_counter`, `unpaid`, `on_bill` or `paid` (an Rp0 bill settled by closing).
   - The server sets `nothingDue` on:
     - the guest order (`getGuestOrder`, `PlacedOrder`);
     - Counter's order rows and order view (`orders.ts`);
     - the quote (`GuestQuote.nothingDue`: the priced total is Rp0).
   - `place.ts` `awaitsPayment`, `board.ts` `needsPayment` and `counter/nothing-due.ts` read the same rule.
   - Tests:
     - `tests/nothing-due.test.ts` (unit);
     - `tests/counter-board.test.ts`: an Rp0 `pay_at_counter` order offers no "Terima bayar";
     - DB asserts in `counter-pay-first-kitchen` that the Counter view carries `nothingDue`.
2. **Screens read it.**
   - Checkout: with `quote.nothingDue`, the payment block says "Tidak ada yang perlu dibayar", shows no payment channel picker, and the button is "Kirim pesanan".
   - Counter: list, board and sheet tag an Rp0 order "Tidak perlu bayar".
   - Ringkasan and Laporan: `AWAITING_PAYMENT` leaves out orders with `grand_total = 0`.
   - Tests:
     - DOM test of `PaymentIntro` for nothing due;
     - `checkoutButtonText` unit;
     - `report-performance` DB: an Rp0 `pay_at_counter` order is not `unpaidOrders`.
3. **Reprint checks the order first.** In `kitchenTickets`, a reprint of a cancelled or expired order answers `409 invalid_state` with `reason: "closed"` ("Pesanan ini sudah batal."), before the `awaits_payment` check. Test: a DB case in `counter-pay-first-kitchen`, where a cancelled order still flagged gets `closed`, not `awaits_payment`.

**#547**

4. **Rp0 online checkout.**
   - In `prepareGuestOrder`, `online` becomes "the channel is paid online first and the priced total is above Rp0". An Rp0 cart is saved as an Rp0 `pay_at_counter` order with nothing due. It is never marked `paid` (D4).
   - It goes to the kitchen, stock and ESB at once (`posPaid` already treats Rp0 `pay_at_counter` as paid in full). No payment row is inserted and the gateway is never called.
   - `quote.payment` stays `online`, so the page loaded for that channel does not change. `quote.nothingDue` drives checkout.
   - Test: `midtrans-payments` DB. Placing an Rp0 cart answers `placed` / `pay_at_counter`, with no `payments` row, no Snap call, one ESB job and `nothingDue` true. There is no `pending_payment` order.
5. **Pembayaran at 390 px.**
   - Below 560 px, the Refund menunggu table stacks each refund as a block with labelled cells (`data-label`) inside its card.
   - The wrap gets `max-width: 100%` and `min-width: 0` so it never widens the page.
   - Evidence: QA's 390 px smoke (no local browser).

**#556**

6. **Comments.** Correct the comments at `place.ts:1518-1519` and on `closeTableSession`.
7. **`payment.take` to settle on close.**
   - On the settle branch only, `closeTableSession` requires `payment.take`. Without it, Counter answers `403 forbidden` with "Menutup bill ini menandainya lunas. Minta kasir yang bisa menerima bayar." and `details.permission: "payment.take"`.
   - A paid or empty bill still closes with `table.manage`.
   - `docs/COUNTER_API.md` is updated.
   - Tests in `counter-pay-first-kitchen` DB:
     - `table.manage` alone is refused on an Rp0 bill;
     - `table.manage` alone closes a paid bill;
     - both permissions close the Rp0 bill.
8. **Status page reads `nothingDue` (N-2).** The lead says "Tidak ada yang perlu dibayar." and the total row says "Total" whenever `order.nothingDue`. That covers `pay_at_counter`, `on_bill` and `paid` by closing. Tests: `guest-order-status-dom` cases for Rp0 `on_bill` and Rp0 `paid` without a payment; an order comped to Rp0 after it was placed switches on the next poll.

## Definition of Done

- [ ] One rule (`nothingDue`) decides "nothing to pay". The guest page, checkout, Counter's board, list and sheet, Ringkasan/Laporan and kitchen release all read it.
- [ ] An Rp0 order at placement, and one comped to Rp0 after placement, read "nothing to pay" on the guest page.
- [ ] A reprint of a cancelled order with the flag answers `closed`, not `awaits_payment`.
- [ ] An Rp0 cart at a store paid online first is placed with no payment, goes to the kitchen and ESB, and leaves no `pending_payment` order.
- [ ] Studio › Pembayaran does not scroll sideways at 390 px with pending refunds.
- [ ] Both comments are correct.
- [ ] Closing an Rp0 bill needs `payment.take`. Closing a paid or empty bill does not.
- [ ] No guest page shows "Lunas Rp0" for an order that was never paid.
- [ ] Each new test fails without its change.

## Verification

- `npm run typecheck`, `npm run lint`, non-DB `npx vitest run` and `npx tsx scripts/ci/form-fields.ts`, all locally.
- DB suites run in CI only (`counter-pay-first-kitchen`, `midtrans-payments`, `report-performance`). No database credentials are used locally.
- 390 px screenshots of checkout (Rp0), the guest status page (Rp0 on bill) and Studio › Pembayaran come from QA's smoke.

## Rollout

- No migration, env var or Coolify change.
- The API changes are additive. Counter rows and orders carry `nothingDue`. `table-sessions/:id/close` may answer `403` for a custom role without `payment.take`; the default roles hold both permissions.
- Roll back by reverting the PR.

## Plan review

- **Coherence.** Units 1-2 and 8 make the rule single and visible everywhere. Unit 4 removes the 500 by not opening a payment for Rp0, which reuses the Rp0 counter path that #536 already pushes to ESB. Unit 7 gives the money side back to `payment.take`.
- **Feasibility.** Each unit maps onto the code found above.
  - Unit 4 needs only `online` to read the total, because `awaitsPayment`, the stock and the push already handle a non-online Rp0 order.
  - `resumeOnlineOrder` returns early when `online` is false, so a retried Rp0 checkout with the same key returns the saved order.
- **Rules.**
  - D4: an Rp0 online order is not marked `paid` by the browser. It is `pay_at_counter` with nothing due, which `posPaid` already counts as paid in full.
  - ESB once fully paid: still met.
  - T3: the refusal path of unit 7 and the no-payment path of unit 4 are tested.
- **Risk.**
  - The risky paths are `src/server/order` and `src/server/counter`, the payment side. This is a payment bundle with UI under one goal, so it stays under about 1,500 lines (process.md).
  - Finding: Ringkasan's SQL cannot call the TS helper. `AWAITING_PAYMENT` mirrors it (`grand_total > 0`), with a comment pointing at the helper. A DB test pins it.

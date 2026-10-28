# Pelanggan on a table bill (#611)

## Problem

Counter's Pelanggan panel (look up the guest, prove the number, use a voucher; #607, #608, #610) is only offered when one order is paid. A table bill holds several orders (rounds) and is paid once, so a bill cannot collect points or stamps on the number the cashier finds, and cannot use the guest's voucher. The PM CRM decided the rules on the issue (28 Oct 2026, rules 1–8). The cashier notices: the panel shows on the bill's pay sheet and says what the bill earns.

## Research

- A table bill is a `table_sessions` row; each round is an order with `table_session_id` (`src/server/counter/tables.ts:10`). An order on a bill cannot take its own payment: `balance()` refuses it ("bayar lewat bill meja", `src/server/counter/payments.ts:238`). Payments on a bill carry `table_session_id`; when they add up to the bill's total, `settle()` marks every order paid (`payments.ts:272`). So a bill is paid as one whole; split payments on a bill (equal shares, by item) are parts of that one payment.
- The pay sheet shows the panel only for an order target: `memberOffered` needs `"orderId" in target` (`src/components/counter/PaySheet.tsx:237`). The panel's routes are all `orders/:id/...` (`src/server/counter/http.ts:239-255`).
- CRM earns per order: `applyOrderSnapshot` gives each completed order `pointsForSpend(counted)` or `stampsForOrder(counted, min)` (`src/server/crm/orders.ts:176-223`). A bill of 4 orders over the stamp minimum gives 4 stamps; points round down per order, so the bill earns less than its total would.
- A member voucher is one `order_discounts` row per redemption (`order_discounts_crm_redemption_uq`, `db/migrations/0025_guest_crm.sql:60`), held for one order (`crm_voucher_redemptions.source_order_id`) and committed when that order is paid (`commitOrderLoyalty` in `settle`).
- Proofs (`counter_member_proofs.order_id NOT NULL`, migration 0096) and number events (`counter_customer_number_events.order_id NOT NULL`, 0098) are per order.
- Existing tests: `tests/counter-member.test.ts` (84 rows, #403/#608/#610), `tests/crm-stamps.test.ts`, `tests/counter-member-panel-dom.test.ts`.

Claims of the issue that held: the panel is missing on a bill since #607. Rule 5 ("a bill paid separately per order") is the pay-per-order table orders outside a bill: they are separate orders with their own pay sheet and panel already, so they need no change.

## Decision (PM CRM rules 1–8, how each is met)

1. **The bill's number.** "Cari" or a proof on the bill keeps the number on the bill (`table_sessions.customer_phone`, `customer_phone_origin`). When the bill is paid in full, `settle()` copies it to every order on the bill with no number of its own, in the same transaction, before the orders complete. Rounds added after "Cari" are covered too.
2. **An order's own number stays.** Only orders with `customer_phone IS NULL` take the bill's number. The bill's own number follows the #610 rules: a proven one is replaced only by a proof, an unproven one only after "Ganti nomor", a member voucher keeps its owner's number. The copied number keeps the bill's origin: `cashier` when the cashier gave it, so it never triggers the automatic web status receipt for a QR round; `counter_proven` when the guest proved it, so the guest gets the receipt they proved it for (Hermes on #652).
3. **One stamp per payment.** CRM groups the completed orders of one bill and one customer (`crm_orders.bill_ref`, from `orders.table_session_id`). The group earns once on its summed counted spend: `stampsForOrder(sum, min)` in stamp mode, `pointsForSpend(sum, …)` in points mode. The earning sits on the group's lead (its earliest order that still counts), the others hold 0. Every apply of an order in a group rebalances the whole group under a bill lock, so the order in which the relay applies the rounds does not matter.
4. **One voucher per payment.** The bill takes one member voucher, refused while any order on the bill carries a member voucher or a bill promo. Minimum spend and the discount are worked out on the whole bill (all its lines, its subtotal and what other discounts left). The voucher's `order_discounts` row goes on one order of the bill: the order with the most left to discount among those with no number of their own (or the bill's number). The discount is capped at what that order has left, so no order goes below zero. Proof is still required.
5. **Bills paid per order** are not bills; unchanged.
6. **Refunds** go through the same rebalance: a full refund of the lead moves the group's earning to the next order that counts; a part refund that takes the bill under the stamp minimum takes the stamp back. `debitPoints(allowPartial)` keeps the balance at zero or above.
7. **Anomaly.** The voucher event is written once, for the bill's voucher order, so a bill is one use. The number event is written for the bill's first order with no number of its own.
8. **Cashier's view.** The bill's pay sheet shows the panel. The view carries `bill: { amount, ownNumber }`, and the panel says "Poin dari Rp240.000 untuk semua pesanan di meja ini yang belum punya nomor." (stamp mode: "Satu stempel dari …" when the amount reaches the minimum), plus "1 pesanan sudah punya nomor sendiri; poinnya tetap ke nomor itu." when there is one.

Interpretation, said on the PR: a bill paid in several split payments is one payment for points, stamps and the voucher, because its orders only become paid when the last part is taken.

## Principles that apply

`code.md` (smallest complete change, ponytail), `data-security.md` (merchant/store scope on every query; the cashier sees only masked numbers, #403's `noLeak`), `testing.md` T1–T4 (guard rows below, broken once), CLAUDE.md money as integer rupiah.

## Units

1. **Migration 0103** `table_bill_member.sql`: `table_sessions.customer_phone`, `customer_phone_origin` (`cashier`, `counter_proven`); `counter_member_proofs.order_id` nullable plus `table_session_id` (exactly one of the two); `crm_orders.bill_ref`. `npm run db:types`.
2. **CRM group earning**: `OrderSnapshot.billId`; `applyOrderSnapshot` takes `crm:bill:<id>` after the order lock and rebalances the bill's groups for the old and new customer. Test: `tests/crm-bill-earning.test.ts`.
3. **Counter server**: a bill target in `member.ts` (`sendMemberCode`, `verifyMember`, `memberView`, `attachBillNumber`, `applyBillVoucher`, `redeemBillReward`), routes `table-sessions/:id/member…`, commands `table_session.customer_phone`, `table_session.member_voucher`, `table_session.member_reward`; `settle()` copies the number. The per-order member routes refuse an order on a bill. Test: `tests/counter-bill-member.test.ts`.
4. **Counter UI**: MemberPanel takes a bill target; PaySheet offers it for a bill; copy in `member-copy.ts`. Test: DOM rows in `tests/counter-member-panel-dom.test.ts`.
5. **Docs**: ADR-081, `docs/COUNTER_API.md`, `docs/ROADMAP.md`.

## Guard rows (PM's requested tests)

| Row | Case | Expected |
|---|---|---|
| B1 | Bill of 3 orders, one with the guest's own number; Cari on the bill; paid | 2 orders take the bill number, the third keeps its own; points on the bill number = `pointsForSpend(sum of the 2)` |
| B2 | Stamp mode, bill of 3 orders each under the minimum, together over it | exactly 1 stamp; applying the rounds in any order gives 1 |
| B3 | Voucher on the bill, then a second | first on the bill's voucher order with a bill-level discount; second `409 one_voucher`; per-order voucher on an order of the bill refused |
| B4 | Part refund of one round taking the bill under the stamp minimum; full refund of the lead in points mode | stamp taken back; points move to the remaining orders' sum, balance never below 0 |
| B5 | Proven bill number, then Cari another | `proven_number`; a proof replaces it |
| B6 | No-leak, other store's bill, test bill, closed bill | refused or masked |

## Definition of Done

- [ ] Rules 1–4, 6–8 hold, each by a row above that failed before the change.
- [ ] A bill's pay sheet shows Pelanggan with the sentence of rule 8.
- [ ] `npm run check` and the database suites pass.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/crm-bill-earning.test.ts tests/counter-bill-member.test.ts tests/counter-member.test.ts tests/crm-stamps.test.ts tests/counter-member-panel-dom.test.ts`, then `npm run check`.

## Rollout

Migration 0103 runs on start (ADR-031), additive only. Orders applied to CRM before the deploy have no `bill_ref` and keep what they earned. Roll back by reverting the PR; the columns stay unused. QA smoke on a local build before merge, production test after.

## Plan review

- Deadlock: a rebalance updates other orders' `crm_orders` rows. The bill lock is taken right after the order's own lock and before its `crm_orders` row lock, in every apply, so two rounds of one bill queue on the bill lock instead of crossing.
- Voucher cap: a bill-level discount larger than its order's remainder is capped. Only possible when one voucher is worth more than the biggest round; said in ADR-081.
- Customer order count still counts each round as an order (`refreshCustomerTotals`); out of scope, noted on the PR.

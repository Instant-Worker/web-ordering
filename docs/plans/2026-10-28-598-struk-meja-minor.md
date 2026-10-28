# Struk bill meja dan temuan minor (#598, #595, #627)

## Problem

A table bill gets no WhatsApp struk today, because a struk of one order would mislead (#598, PM ordering of 21 Oct). #595 left small findings from the smoke of #592 and a crashing `crm:seed-demo`. #627: a Manajer who may only read is still invited to send a promo from an empty card. QA sees the bill page and the WhatsApp message on Counter-paid table bills, the empty Kirim pesan card as a Manajer, and `npm run crm:seed-demo` running.

## Research

- `orderReceiptGate` answers `table_bill` for any order with `table_session_id` (`src/server/receipts/state.ts`), and `dueReceipts` returned nothing for it (`due.ts`). Per-order receipts work.
- `settle` marks every order of the bill paid and then the session `paid`, in one transaction (`src/server/counter/payments.ts:272-304`), so the relay reads a settled bill.
- The receipt page (`struk/[token]/page.tsx`) reads an `order_receipts` row (migration 0084, one per order and number). A bill needs a token too; the row of its carrier order serves, so no migration.
- `GuestTableBill` and the aggregation of charges already exist for the guest's running bill (`table-service.ts`); `billOfSession` now serves both.
- #595 items on main already: 1 and 2 (`receiptFieldStart`, Kirim off after an answer), 3 (non-breaking number), 5 (checkout line), 6 (no struk before payment, decision B). Not yet: the seed script still crashed (`scheduleCampaign` moved to `send-reach.ts`; nothing type-checked `scripts/*.mts`), and item 4 (HTTP 200 for a wrong token).
- Item 4: Next documents that a `loading.tsx` boundary commits `200` before `notFound()` runs (`docs/01-app/02-guides/streaming.md`, "Status codes"). A real 404 needs the check before the boundary, in `proxy.ts`, which runs on Node here. Not done: a database call in the proxy for one noindex page costs more than the soft 404 does. The page keeps `noindex`.
- #627: the same card exists on Voucher and Kartu gosok, inviting a Manajer without `crm.write`.
- Existing tests: `tests/wa-receipts-flow.test.ts`, `counter-wa-receipt.test.ts`, `checkout-wa-receipt-dom.test.ts`.

## Principles that apply

`testing.md` T1, T2, T4 (mutations run); `data-security.md` D1 (every query scoped by merchant and store; the token page shows nothing personal); `frontend.md` F3, F5; `code.md` C4; `ponytail.md`.

## Units

1. **seed-demo and typecheck**: import from `send-reach`; `tsconfig` includes `**/*.mts`.
2. **#627**: `EmptyCard`, used by Kirim pesan, Voucher, Kartu gosok. Test: `tests/crm-empty-card-dom.test.ts`.
3. **Bill struk, server**: `dueReceipts` (bill carried by the first guest order with a number once the bill is paid), `getReceipt` (order or bill), `billOfSession`. Test: `tests/wa-receipts-flow.test.ts`.
4. **Bill struk, screens**: `BillReceiptView`, checkout line for a bill, Counter text for `table_bill`. Tests: `tests/bill-receipt-dom.test.ts`, `checkout-wa-receipt-dom.test.ts`, `counter-wa-receipt.test.ts`.
5. **Docs**: ADR-071 amendment, COUNTER_API, ROADMAP.

## Definition of Done

- [x] A table bill paid in full sends one struk to the first guest number on it, linking a page with every order, the total, the paid amount and method; none before payment or on a part payment.
- [x] Per-order receipts unchanged; the cashier's tap on a bill order still sends nothing.
- [x] `crm:seed-demo` runs; typecheck covers scripts.
- [x] A read-only Manajer sees no invitation on the empty promo, voucher and kartu cards.

## Verification

`npx tsc --noEmit`, `npx eslint`, the touched suites and the CRM, counter and order suites on a throwaway PostgreSQL 16 (`TEST_DATABASE_URL`). Screenshot of the bill page at 390 px.

## Rollout

No migration, no env. Revert the PR to roll back. #603 (Counter Android) must change its `table_bill` text: see COUNTER_API.md.

## Plan review

One pass: the cashier's tap could have sent the bill struk too; left out, since no screen offers it for a bill (D4 of the #402 plan) and a second carrier would break "one struk per bill".

# One counter payment flow: cash, EDC per terminal, QRIS (#154)

## Problem

PRD P12, Phase 1. Counter takes cash and standalone EDC cards with a typed approval code, and nothing else: QRIS and e-wallets reach the merchant only through the guest's own online checkout. Stores run several EDC machines (one per bank), and at shift close and day close the cashier has to match each machine's settlement slip against Servana, which today shows one total per card type. The issue asks for: a store-level list of EDC terminals (bank and name) that the cashier picks from when taking a card, with totals per terminal in the shift report and the day close; QRIS from the cashier screen through the payment-provider interface, with the QR on the counter and paid state only from the gateway; one payment sheet for the three methods with split bill still working. Cashiers, supervisors closing shifts and the merchant's finance staff notice.

## Research

What the code does today (checked on `origin/main` at 897bad3):

- **Counter payments** are `takePayment` in `src/server/counter/payments.ts:65`. `loadMethod` (`:36`) refuses any method with an `integration_id` or a type other than `cash`/`card_present` (`:47`), so QRIS is refused with 422 today, and `tests/counter-api.test.ts:497` asserts exactly that. A card needs `referenceNo` (`:77`); the payment row is inserted `paid` with `idempotency_key = counter:<id>` (`:118`). Split bill is several payments against one order or table session until `paid + amount === grandTotal` (`:126`), under `lockKey` plus the order or session row lock (`:96`, `balance` at `:131`).
- **The payment sheet** is `src/components/counter/PaySheet.tsx`: methods are radio buttons from `snapshot.paymentMethods` (`:198`), a card shows one "Kode approval EDC" field (`:251`). It keeps the payment id and idempotency key until an answer arrives (`:84`).
- **Methods offered** come from `listCounterPaymentMethods` (`payments.ts:228`), filtered to `integration_id IS NULL` and cash/card types, delivered in the offline snapshot (`src/server/counter/snapshot.ts:38`, typed in `src/lib/counter/types.ts:79`).
- **Offline**: commands replay through `src/server/counter/sync.ts`; migration 0004 forbids an offline gateway payment (`payments_offline_without_gateway`, `db/migrations/0004_counter_offline_kitchen_daily_close.sql:34`). Cash and EDC work offline; QRIS cannot.
- **Shift report**: `shiftSummary` (`src/server/counter/shifts.ts:126`) groups paid payments of the shift by method code; it is shown in `ShiftScreen.tsx:59` and printed by `shiftReport` (`src/lib/printing/layout.ts:444`, document type `ShiftReportDocument` in `src/lib/printing/documents.ts:173`).
- **Day close**: `close_business_day()` (last defined in `db/migrations/0021_crm_review_fixes.sql:53`) writes immutable snapshot tables (`daily_closing_payments` keyed by method code, `0004:166`, with `reject_snapshot_change` triggers). `dayReport` (`src/server/counter/day-close.ts:84`) reads them; Counter reaches them through `GET reports/day` and `GET day-closings/:date` (`src/server/counter/http.ts`). There is no day-close screen in the Counter web app; the API answer is the report.
- **No EDC terminal concept** exists: `payments` has `reference_no` only (`0001_initial_schema.sql:811`). Studio's Pembayaran page (`src/app/admin/(app)/m/[merchant]/payments/page.tsx`) has a per-store card with `StorePaymentEditor` and `MethodOrderEditor`.
- **Payment provider port**: `src/lib/integrations/payment-provider.ts` has `createCheckout` (Snap) and `getStatus` only. `MidtransPaymentProvider` (`src/server/payments/midtrans/adapter.ts`) implements Snap and the status API through an injectable transport; no Midtrans SDK. `payments.qr_string` already exists (`0001:819`) and is unused.
- **Online payments domain** (`src/server/payments/online.ts`) assumes a gateway payment belongs to an order (`applyIn` joins `orders` on `p.order_id`, `:258`), and so do the notification lookup (`src/server/payments/midtrans/notify.ts:53`), the sweep (`online.ts:583`) and Counter's online-payment guard (`src/server/counter/online-payment.ts:20`), which treats any paid gateway payment on an order as "already paid online". A counter QRIS payment must not be taken for a guest's online payment by any of these.
- **Tests**: `tests/counter-api.test.ts` (Counter end to end, split bill at `:494`, day close at `:1084`), `tests/counter-operations.test.ts` (day close SQL), `tests/midtrans.test.ts` and `tests/midtrans-payments.test.ts` (adapter, verification, notifications with a fake transport), `tests/demo-payment.test.ts`.

Claims of the issue: "Counter takes cash and standalone EDC cards (approval code typed in)" holds (`payments.ts:77`). "QRIS/e-wallets only through the guest's online checkout" holds (`payments.ts:47`).

## Principles that apply

`data-security.md` D1 (merchant and store scoping, two-merchant test), D2 (forward-only migrations 0045 and 0050; safe while the previous version serves), D3 (integer rupiah), D4 (QRIS paid only from a verified notification or a status check), D5 (idempotent QRIS creation and notification), D6 (server key never leaves the server), D7 (Midtrans Core API QRIS details marked as assumptions), D8 (raw notifications kept, redacted). `testing.md` T1, T3 (refusals: wrong store's terminal, inactive terminal, missing terminal, amount mismatch, duplicate transaction, replay), T5, T6. `code.md` C4, C5. `frontend.md` F3 (large touch targets, names, focus), F5 (screenshots). CLAUDE.md ordering rules: paid state only from the gateway, verify order id, gross amount, status and fraud status; idempotency keys; no UI or order code on the Midtrans SDK.

## Split

Three stacked PRs, because together they are well over 1,000 lines, the QRIS part is the risky one, and the lead asked for the shift and naming fixes first:

- **PR0 (`claude/prd-phase-1-pun4sw-bayar-shift`, on `main`)**: shift totals count orders paid in the shift, cash named "Tunai" (migration 0045), cash switched on with a channel paid at the till, the Midtrans form folded on Pembayaran. Refs #154.
- **PR1 (`claude/prd-phase-1-pun4sw-bayar`, on PR0)**: EDC terminals and per-terminal totals, the approved EDC sheet, the shift close per way of paying, the `config` live topic, migration 0050, ADR-055. Works offline as today.
- **PR2 (`claude/prd-phase-1-pun4sw-bayar-qris`, on PR1)**: counter QRIS through the provider port. No migration needed (it uses `payments.qr_string`, `integration_id` and `device_id`, which exist).

## Units

PR1:

1. **Schema**: `0050_edc_terminals.sql` adds `store_edc_terminals` (merchant, store, bank, name, active, sort order; unique active name per store), `payments.edc_terminal_id` (nullable FK), `daily_closing_edc_terminals` (immutable like the other snapshot tables) and redefines `close_business_day()` with one extra insert per terminal. `npm run db:types`.
2. **Terminals service**: `src/server/payments/edc-terminals.ts`: list, create, update (rename, bank, deactivate) scoped by merchant and the staff member's stores, audited. Studio section "Mesin EDC" in each store card of Pembayaran, with server actions.
3. **Counter rule**: snapshot carries the store's active terminals; `payment.create` takes `edcTerminalId`; online, a card payment needs an active terminal of this store when the store lists any; a terminal of another store or merchant is refused online and offline; offline replays accept a terminal deactivated since (the card was charged). Cash refuses a terminal.
4. **Totals**: `shiftSummary` adds `edcTerminals` (count and amount per terminal, plus "Tanpa mesin" for card payments without one); Counter's shift screen and the printed shift report show them; `dayReport` reads `daily_closing_edc_terminals`.
5. **Payment sheet**: terminal chooser (large buttons, bank and name) under the card methods, kept per split part; approval code as before.
6. **Tests**: `tests/counter-edc-terminals.test.ts` (PostgreSQL): two merchants, terminal refusals, split bill across two terminals and cash, shift totals per terminal, offline replay with a deactivated terminal, day close snapshot per terminal and its immutability; layout test for the printed lines.

PR2:

7. **Port**: `PaymentProvider.createQrisCharge` (optional capability) and `cancel`; `MidtransPaymentProvider` implements them with the Core API (`POST /v2/charge` with `payment_type: "qris"`, `POST /v2/{id}/cancel`), marked as assumptions; a fake provider in tests.
8. **Counter QRIS domain**: `src/server/counter/qris.ts`: `startCounterQris` (validate balance under the counter locks, insert a `pending` payment with `integration_id`, `device_id`, `shift_id` and `idempotency_key = counter:<id>`, commit, then charge for the exact rupiah amount, store `qr_string`); `checkCounterQris` (server status check, then apply under the same locks: provider payment id, gross amount, transaction id unique, `paid` only for settlement or capture/accept; then settle the bill as cash would); `cancelCounterQris` (status check first; cancel at the gateway; a late settlement after cancel is flagged for refund). Notifications and the sweep route counter payments here; `refuseWhilePayingOnline` and the guest's status page ignore them.
9. **Counter API and UI**: `POST payments/qris`, `GET payments/:id`, `POST payments/:id/cancel` (online only); the sheet shows QRIS as a third method, the QR drawn from `qr_string`, polling every 3 s, and QRIS disabled offline or without a connected gateway with the reason.
10. **Tests**: `tests/counter-qris.test.ts` (PostgreSQL + fake provider): idempotent start, wrong amount and foreign transaction refused, a browser cannot mark it paid, notification path, split with cash, cancel then late settlement flagged, refused offline; adapter tests for the charge request shape and money conversion.

### Added to PR1 after persona, QA and design review

- **Plain names, one switch for cash** (persona bayu, QA-A03): `cash_at_counter` shown as "Tunai"; a channel paid at the counter turns on Tunai (`src/server/payments/counter-cash.ts`); the Midtrans form on Pembayaran folds away until an account exists, and long fields wrap at 390 px.
- **Live config** (persona sari): EDC machine and payment method changes notify the `config` live topic; Counter reloads its snapshot.
- **Shift totals** (persona bayu and sari, QA-G02, Hermes on #170): an order counts in the shift that took it; one without a shift (a guest QR order paid at the till) counts in the shift that took its money.
- **Approved EDC design** (f1-bayar, canvas v42): code 4 to 8 letters or digits, optional last 4 card digits (`payments.card_last4`), warning on a code reused on the same machine (QA-154-03), no-machine messages for manager and cashier.
- **Shift close per way of paying** (board f1-tutup-shift): Tunai with drawer count and difference, QRIS, Kartu split per machine, "Semua".

### Built in PR2

- Port: `createQrisCharge` and `cancel` on `PaymentProvider`; Midtrans Core API adapter (shapes assumed, see ADR-055).
- Server: `src/server/counter/qris.ts` (start, check, cancel, sync from notification, sweep from the payments tick), routes `POST payments/qris`, `GET payments/:id`, `POST payments/:id/cancel`; guest payment paths skip rows with a `device_id`.
- Counter: QRIS tab on the payment sheet with the code, countdown, "Kode kedaluwarsa" with "Cek status" before "Buat kode baru", "QRIS belum aktif" and "Perlu internet" when it cannot be used.
- Tests: `tests/counter-qris.test.ts` (one code per payment id, paid only from a verified gateway status, reused transaction refused, split bill with cash, late settlement to refund, cancel race, expiry, Midtrans retry and refusal, store scoping, never offline) and `tests/midtrans-qris.test.ts` (adapter mapping).

## Definition of Done

- [ ] Studio lists, adds, renames and deactivates EDC terminals per store; staff limited to some stores manage only theirs.
- [ ] The cashier picks the terminal and enters the approval code; the server refuses a card payment without a terminal when the store has terminals, and a terminal from another store.
- [ ] Shift report (screen and paper) and day close show EDC count and amount per terminal.
- [ ] Counter QRIS: QR shown on the counter, created through the provider port idempotently, paid only from a verified notification or a status check with amount and transaction checks; disabled offline with a reason.
- [ ] One payment sheet for cash, EDC and QRIS, large touch targets, split bill across the three.
- [ ] Tests above exist and fail without the change.

## Verification

`flock … npm run check` (lint, typecheck, tests, build) with `TEST_DATABASE_URL` set; the two new suites; Playwright screenshots of the payment sheet and shift screen at 390 px and desktop, and of Studio's terminal section, in `/mnt/project-files/servana-prd/fase-1/bayar/`.

## Rollout

Migration 0045 only renames a method; 0050 is additive: new tables, one nullable column, and a replaced `close_business_day()` that writes the same rows as before plus the terminal rows, so the previous version keeps working while it serves. A store with no terminals behaves as today (no terminal asked). After merge, each store adds its EDC terminals in Studio > Pembayaran. PR2 needs no env var; Counter QRIS appears only for a merchant whose Midtrans account is on and has QRIS enabled. Midtrans Core API QRIS must be activated on the merchant's Midtrans account (manual step, merchant). Roll back by reverting the PR; the tables stay unused.

## Plan review

- Coherence: units 1–6 cover the EDC criteria, 7–10 the QRIS criteria, 5 and 9 together the one sheet.
- Feasibility: the per-terminal day close needs the payments selection of `close_business_day()`, whose temp tables are dropped at the end, so the function is redefined rather than computed in TypeScript (the report must stay an immutable snapshot). Checked that only 0004 and 0021 define it.
- Rules: an offline command from an older Counter build has no terminal; refusing it would lose a sale already charged, so a missing terminal is refused online only and shows as "Tanpa mesin" in totals. Counter QRIS uses `device_id IS NOT NULL` to tell a counter gateway payment from a guest's; every query in `online.ts`, `notify.ts` and `online-payment.ts` that reads gateway payments is changed and tested for it.
- Risk: money path, migration, notifications. Failure-path tests listed in units 6 and 10; owner sign-off required on both PRs.

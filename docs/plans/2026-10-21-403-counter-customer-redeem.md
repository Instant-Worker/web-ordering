# Pelanggan di kasir: cari, verifikasi, tukar voucher (#403)

## Problem

#403 is part B of `servana-crm/03-tambahan-dari-riset.md` (owner-approved 19 Oct 2026) and part 3 of the #402 receipt work. At the till, the cashier types the guest's number and sees a masked name and level, so the order collects points (no code needed, ADR-064). Seeing the balance, vouchers and rewards, and using one, needs proof that the guest owns the number. There are two ways: a WhatsApp code the guest reads out, or the rotating one-time QR from "Poin saya", which only a verified member's phone can show (PM ordering, 19 Oct). Redeeming follows ADR-035 (one member voucher per order) and ADR-062 (the hold follows the payment). It needs a connection. The cashier never sees the full number or the guest's history. Unusual redeeming feeds the shift anomaly score. The target is a voucher redeemed with a code in 5 taps or fewer. Cashiers and guests notice it at the till, and owners on the shift anomaly page.

## Research

- **Member QR exists but is unused.** `issueMemberToken`/`redeemMemberToken` in `src/server/crm/members.ts`: the token is `svm_` plus 32 characters, only its hash is stored, it works once, and only at its merchant. The TTL is 120 s. No route issues one. The only caller is `tests/crm-core.test.ts:772`.
- **Codes.** `createOtp`/`verifyOtp`/`recordOtpSend` in `src/server/crm/guest.ts:39-120`: 5 minutes, 5 wrong tries, a new code replaces the old one. `identifyGuest` (`src/server/order/loyalty.ts`) sends the code with `sender.send({ otp: { code, senderName } })` and the `otp_send_phone` limit (`src/server/limits.ts:122`, 3 per number per 15 minutes).
- **Wrong tries must be stored.** `verifyOtp` counts a wrong code in its transaction. A Counter *command* rolls its transaction back on any refusal (`applyCommand`, `src/server/counter/commands.ts:497`), which would forget the count. Manager approvals are routes and not commands for this exact reason (`src/server/counter/http.ts:183`). Verification follows them.
- **What the guest sees after verification.** `guestLoyalty` (`src/server/crm/guest.ts:279`) returns points, tier, live vouchers usable at the store and not held, rewards, and the stamp card. `tests/loyalty-privacy-guard.test.ts` pins `loyaltyView` as the only path from it to Servana Order. Counter becomes a second, guarded path.
- **Vouchers on an order.** `checkVoucher` and `holdVoucherForOrder` (`src/server/crm/vouchers.ts:414,523`) handle owner, used, expired, held, store, channel, tier, minimum spend, quota and free dish. `holdVoucherForOrder` releases every earlier hold of the order, so a second voucher would leave the first one's discount row behind. Counter must refuse a second voucher. `holdUntil: null` means no timer of its own; Counter's holds now use the store's payment timeout plus a business day instead (Hermes on #607). Counter's `settle` commits holds through `commitOrderLoyalty` (`src/server/counter/payments.ts:283`), and cancelling releases them (`src/server/counter/orders.ts:1081`). The web voucher path is `redeemVoucherOnOrder` (`src/server/order/place.ts:1211`).
- **Rewards.** `redeemReward` (`src/server/crm/vouchers.ts:295`) checks verification (`isVerified`), tier, store and stamp mode. It is idempotent with a key and joins an open transaction (`inTransaction`).
- **Counter refuses removing a member voucher** (`src/server/counter/orders.ts:974`, "Batalkan pesanan jika voucher tidak jadi dipakai"). ADR-035 says the same. For an order nobody has paid yet, that sends the cashier to cancel the whole order to undo one tap.
- **Changeable.** `assertChangeable(ctx, order, "discount")` (`orders.ts:760`) refuses a test order, a closed order, an order being paid online or by Counter QRIS, a completed order, and one with payments.
- **The manual-discount PIN limit already leaves member vouchers out** (`orders.ts:913-919`), and so do the anomaly scorer (`src/server/anomaly/shifts.ts:181`) and the void path. A member voucher needs no manager PIN: the PRD asks for none, and it spends the guest's own voucher.
- **Anomaly.** Rules live in `src/lib/anomaly/rules.ts`. Event signals flag a shift with `FLAG_AT` and no threshold (`voucher_double_use`, ADR-062). `RULES_VERSION` is 5.
- **Counter UI.** `PaySheet` (`src/components/counter/PaySheet.tsx`) creates the order for a new cart with `prepare()` before the first payment. It already holds the cart's number for the receipt (`receiptPhone`). That is where the member section goes. `qrcode` is a dependency already.
- **Numbers.** Main is at migration 0095 and ADR-076. The runner applies every unapplied file in name order (`src/server/db/migrations.ts:41`), so a lower number such as 0085 would apply in production. On a fresh database, though, it would run before 0086–0095, which this table does not need but which breaks "file order is the order". This plan uses **0096** and **ADR-077**.

## Principles that apply

- `data-security.md`:
  - D1: every query scoped by merchant, and store where relevant.
  - D2: migration 0096, forward only.
  - D3: integer rupiah.
  - D5: idempotent redeem (the command id, plus the reward key).
  - D6: no code, token or full number in logs or events.
- `testing.md`:
  - T1/T3: refusals, duplicates, expiry, wrong merchant or store, an erased guest.
  - T4: the privacy guard is broken once on purpose.
  - T6: the DB suites run.
- `code.md` C3/C4: thin routes; the rules live in `src/server/counter/member.ts`.
- `frontend.md`:
  - F1: `ui-ux-pro-max`, `no-ai-slop`.
  - F3: labels, focus, keyboard, `aria-live`.
- ADR-035, ADR-062, ADR-064, ADR-067 and ADR-058 (test orders).

## Decision table (the rules the tests walk)

| # | Situation | Answer | Side effect |
|---|---|---|---|
| L1 | Look up an active member's number | `member`: masked name, level (none in stamp mode), "Poin terkumpul" | none |
| L2 | Number with no member, or an erased guest | `new`: "Poin masuk ke nomor ini setelah pesanan." | none |
| L3 | Points programme not saved or inactive | `off` | none |
| L4 | Too many lookups from one device | 429 | none |
| V1 | "Kirim kode", WhatsApp can send | `code_sent`, masked number | code row (the number goes on the order at V4/V6) |
| V2 | "Kirim kode", no WhatsApp | refused `verification_unavailable` ("pakai QR member") | none |
| V3 | "Kirim kode", sending fails | `send_failed` | the code is closed, the failure stored |
| V4 | Code right | `verified` with the member view | proof for this order (10 min); number verified; order's number set |
| V5 | Code wrong / expired / too many / none | `wrong` with tries left, or the reason | the try is counted (stored) |
| V6 | Member QR valid | `verified` with the member view | the token is used; proof |
| V7 | QR used, expired, another merchant's, garbage | refused `qr_invalid` | none |
| V8 | Verified, but the number has no member (or an erased one) | `verified`, `member: null` | no proof |
| V9 | Test order, another store's order, unknown order | `test_order` / 404 | none |
| R1 | Use a voucher with a live proof | order repriced with the discount | hold until the payment timeout plus a business day, discount row with `applied_by` |
| R2 | No proof, proof expired, proof for another order | refused `verification_required` | none |
| R3 | Voucher of another guest, another merchant, store, channel, expired, used, held elsewhere, minimum spend, free dish missing | refused with `checkVoucher`'s reason | none |
| R4 | The order has a member voucher already (or another guest's proof would take it over) | refused `one_voucher` | none |
| R5 | Order paid (part or all), being paid online, cancelled, completed, test | `assertChangeable`'s refusal | none |
| R6 | Same command id again | the stored answer | none |
| R7 | Guest erased after verifying | refused `not_found` | none |
| R8 | Reward with points: affordable, tier, store | voucher bought and held on the order | points spent once (key) |
| R9 | Reward refused after the points (min spend, etc.) | refused | nothing spent (one transaction) |
| R10 | Offline | refused (online only) | none |
| D1 | Remove a member voucher before any payment (the cashier who used it, or `order.discount`) | order repriced | hold released; a reward voucher stays with the guest |
| D1b | Every removal at the till (PM condition (a), #607) | removal answered as D1 | `settings_audit_log` row with the cashier, device and masked number; `removed` event; a refused removal writes neither |
| D2 | Remove after a payment | refused (as today) | none |
| P1 | Order paid at the counter | (existing) | hold committed, voucher used |
| P2 | Order cancelled | (existing) | hold released |
| A1 | 3 or more member vouchers to one number in one shift | shift flagged (`member_redeem_repeat`) | anomaly reason with the masked number |
| A2 | Use, remove, use, twice on one number (4 uses, 2 vouchers left; PM condition (b), #607) | shift flagged | reason "4 kali ke … (2 dihapus lagi)"; the shift page lists each use and removal |
| A3 | Use, remove, use once (2 uses) | not flagged | none |
| V8b | Kirim kode to a number with no member, or an erased guest's (M7, PM on #607) | `no_member`, nothing sent | no code row; lookup says `new` |
| V8c | The code's message (B2, PM text on #607) | "Kode {brand} kamu: … ke kasir {cabang} … Berlaku 10 menit. Jangan bagikan …" | brand and store from settings; stempel in stamp mode |
| D3 | `removable` on a paid or cancelled order (Hermes 3) | false | none |
| D4 | `removable` while the guest pays online (Hermes 5605315556, 2) | false, DELETE `online_payment_open`; true once past time and grace | DELETE then ends the payment and releases |
| D5 | `removable` with a counter QRIS open for the order or its table bill | false, DELETE `counter_qris_open` | true once the QRIS is cancelled |
| M3 | Paying from Pesanan with no live proof (QA M3, #606) | masked number and the voucher on the order | order view `customerPhoneMasked`; receipt with `orderPhone` |
| M5 | A voucher or reward the order cannot take (QA M5) | `usable: false`, `why` in the cashier's words; Pakai off | the tap refused the same way |
| M5b | A bill promo on the order (Hermes 5605315556, 1) | every voucher and reward `usable: false`, the `bill_promo` sentence | both taps 409 `bill_promo`, no points spent |
| M5c | A member voucher already on the order | the others `usable: false`, the `one_voucher` sentence | both taps 409 `one_voucher` |
| M5d | A reward above the member's level | not offered | Tukar 422 `tier_too_low` before any points move |
| H1 | Order abandoned past the payment timeout plus a business day (Hermes 1) | hold released by the CRM tick | voucher offered again; the discount can still come off |
| H1b | Late payment after the release, voucher used meanwhile | paid at the discounted total | discount marked "Voucher terpakai ganda" |
| H1c | Reward on an abandoned order | released | reward voucher back with the guest; points stay spent |
| H2, H2b | Shift close, day close, with orders still open | `releasedVoucherHolds` counted in the answer | holds released, paid orders untouched |
| H4 | Member proofs a day past expiry (Hermes 4) | deleted by the CRM tick | none |
| C1 | CRM tick between Pakai and Hapus (QA C1) | hold still held, `removable` true | Hapus releases it |
| C1b | CRM tick, then the hold's expiry | held, then released by the tick | voucher offered again |
| C1c | CRM tick, then paid at the counter | committed by the payment | the next tick keeps it; `removable` false |
| C1d | CRM tick on an unpaid order with the member's number | no points earned | none |
| C1e | A voucher that covers the whole bill | Rp0, committed at once | `removable` false, DELETE `member_voucher_locked` |
| H2, H2b + tick | Shift close, day close, after a CRM tick | as H2, H2b | the tick commits nothing |

## Units

1. **Migration 0096 and the CRM bits.**
   - `counter_member_proofs` (merchant, store, order, CRM customer id, method, device, cashier, expires). No number: it is read from the member, so erasing the guest leaves none (changed while building).
   - `MEMBER_TOKEN_TTL_SECONDS` becomes 90, with the guest QR redrawn every 60 s.
   - Tests: `tests/counter-member.test.ts` (DB).
2. **Counter server** (`src/server/counter/member.ts`):
   - `lookupCustomer`, `sendMemberCode`, `verifyMember` (code or QR), `memberView`, `applyMemberVoucher`, `redeemMemberReward`.
   - `removeDiscount` releases a member voucher on an unpaid order.
   - Routes in `http.ts`; commands `order.member_voucher` and `order.member_reward`.
   - Snapshot `memberLookup`; telemetry events with no number.
   - Tests: the table above, one table-driven DB test.
3. **Anomaly**: the `member_redeem_repeat` event signal, `RULES_VERSION` 6, shown on the shift page. Tests in the anomaly suites.
4. **Guest QR**: `POST /order/[slug]/loyalty/member-qr` (verified session only) and the QR in "Poin saya". Tests: route/DB and DOM.
5. **Counter UI**: the "Pelanggan" section in `PaySheet`: lookup, Kirim kode / Pindai QR, voucher and reward list, remove. Tests: DOM, including the tap count. "Pindai QR member" needs no lookup first (the QR carries the number), so a QR voucher is two taps.
6. **Docs**: ADR-077, `COUNTER_API.md`, the glossary if needed.

## Definition of Done

- [x] Every row of the decision table is a case in the table-driven DB test, with its side effect checked.
- [x] A voucher with a code takes 5 taps or fewer from the pay sheet (DOM test counts them).
- [x] The cashier never receives a full number, history or ledger (privacy guard test on Counter's answers).
- [x] Test orders, offline and other stores are refused.
- [x] The guest QR only for a verified session; one use, 90 s.
- [x] Anomaly event flags 3+ uses at the till for one number in a shift, counting uses removed again (migration 0097).
- [x] `npm run check` and the full DB suite pass.

## Verification

- `TEST_DATABASE_URL=… npx vitest run tests/counter-member.test.ts tests/shift-anomalies*.test.ts tests/guest-loyalty.test.ts`.
- DOM tests for the pay sheet and "Poin saya".
- The full suite with `--maxWorkers=2`, `tsc`, and `eslint .`.

## Rollout

- Migrations 0096 and 0097 run on start and are safe while the old version is serving: each adds a new table only.
- No new env var. The code needs the WhatsApp sender (OpenWA) as the web code does. The QR works without it.
- The Android Counter app (#603 tracks the receipt answers) needs the new endpoints. That is noted in #603, and the web Counter in this repo ships them now.
- Roll back by reverting the PR. 0096 and 0097 stay, unused.

## Plan review

- **Coherence.** Units 1–2 carry every row except A1 (unit 3) and the QR's issuing side (unit 4). Unit 5 is the tap target.
- **Feasibility.**
  - Verification cannot be a command (wrong tries roll back), so it is a route, like approvals. Redeeming *is* a command, so a double tap replays.
  - The order exists before a voucher: the pay sheet already calls `prepare()` first.
- **Rules.** CLAUDE.md: "revalidate price before payment". The voucher reprices the order on the server, and `holdVoucherForOrder` rechecks under the programme lock. Money stays integer.
- **Risk.**
  - It touches `src/server/order`-adjacent pricing (order discounts) and a migration, so it gets failure-path tests (T3).
  - Removing a member voucher reverses ADR-035's "Counter cannot remove". That is only for an order with no payment, and the hold is released in the same transaction. ADR-077 records it.
- **Owner decisions taken from the PRD, not invented.**
  - The anomaly threshold of 3 uses for one number in one shift: the PRD gave no number. The PM approved 3 on #607; it only flags the shift report, never blocks the cashier, and is to be revisited with pilot data. The PM also approved the ADR-035 change on two conditions: every removal is audited, and uses are counted per number per shift, so use, remove, use counts twice (migration 0097, ADR-077).
  - No manager PIN: the PRD names none.

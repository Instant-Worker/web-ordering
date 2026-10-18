# Manager PIN, void after payment with refund, partial void and waste (#158)

## Problem

On Counter only a role permission decides who may void an item (`order.void`), cancel an order (`order.cancel`) or give a discount (`order.discount`). A cashier without it is stuck, there is no approval step, and failed attempts leave no trace. A paid order cannot change at all (`assertChangeable` refuses "perubahan butuh refund"), so a guest who already paid cannot drop one item. Product decided (17 Oct 2026, design README "Keputusan product", and the lead's notes of 17 Oct):

- A manager PIN per staff member: hashed, attempts limited, every approval logged (who approved, for whom, which item, the reason). It also feeds the anomaly score (#152).
- A manual discount over a limit needs the PIN. The default is above 20% of the order total. The owner sets it per store, including "selalu" and "tidak pernah". Studio promos never need it. Approved discounts still count in the anomaly score at a lower weight (eng-anomali, through the lead).
- Void after payment: a cash refund comes out of the drawer and lowers the shift's expected cash; QRIS or EDC goes to Studio "Refund menunggu" (manual, ADR-034). The PIN is always needed.
- Partial void: "1 dari 2".
- A void or cancel after the kitchen ticket needs a reason, with nothing preselected. "Sudah dibuat / bahan terbuang" keeps the stock out and records it as waste. Any other reason returns the stock.
- QA round 0b (#161): the unique index `ingredient_movements_void_once` allows one `sale_void` per order item and ingredient, so a second partial void on one line would hit it. And `returnOrderIngredients` never returns stock once an item went to the kitchen, whatever the reason.

Cashiers, managers and owners notice it on Counter, and owners in Studio (PIN, the discount limit, pending refunds, reports).

## Research

- Permissions: `requirePermission(ctx.actor, …)` at the top of `voidItems`, `applyDiscount`, `removeDiscount` and `cancelOrder` (`src/server/counter/orders.ts:728-850`); `createOrder` checks `order.discount` for discounts sent with a new order (`orders.ts:349`). The default roles: Kasir has `order.cancel` but not `order.void` or `order.discount`; Manajer toko has all three (`db/migrations/0014_staff_invites.sql:50-54`).
- `memberships.pin_hash text` exists from the first schema (`0001_initial_schema.sql:77`) and nothing reads or writes it (grep of `src`). There is no attempt counter or lock.
- A paid order is refused by `assertChangeable` → `hasPayments` (`orders.ts:701-726`). `refunds` and `refund_items` exist (`0001:829-849`), with `check_refund_total` refusing refunds over the payment. Only the online-payment path writes `refunds`, as `pending` (`src/server/payments/online.ts:351`); Studio lists and settles pending ones (`src/server/payments/refunds.ts`, Pembayaran › Refund menunggu). `refunds` has no shift.
- Shift cash: `expected = opening + cash payments + cash_in - cash_out` (`src/server/counter/shifts.ts:195-199`, and `:114` at close). Refunds are not counted, so a cash refund must be added there.
- Void today: whole top-level lines only; it sets `voided_at` on the line and its customizations, returns dish stock (`returnVoidedStock`) and ingredients (`returnOrderIngredients`), reprices, prints a void ticket, and cancels the order when nothing is left (`orders.ts:728-777`). There is no quantity.
- Ingredients (ADR-051, `src/server/costing/deduction.ts`): `sale` once per item and ingredient; `returnOrderIngredients` returns only items not yet `kitchen_printed_at`. The index `ingredient_movements_void_once (order_item_id, ingredient_id) WHERE type='sale_void'` allows one return per line (`0041:89`). The check `(type IN ('sale','sale_void')) = (order_item_id IS NOT NULL …)` (`0041:84`) forbids a `waste` row tied to an order item.
- Settings: new per-store settings are coalesced in code, not added to `effective_store_settings` (ADR-050; `src/server/printing/settings.ts` is the example).
- Offline: Counter queues commands and replays them (`commands.ts:54`, `ctx.offline`). A PIN check needs the server or a verifier on the device.
- Counter UI: the board, order sheet and `VoidSheet` with reason chips are in #199 (not on main yet); the PIN pad and refund screens build on it.
- Existing tests: `tests/counter-api.test.ts` (void, cancel, discount, payments, shifts), `tests/costing.test.ts` (deduction), `tests/day-close*.test.ts`, `tests/studio-reports.test.ts`, `tests/payments-refunds*.test.ts`.

## Principles that apply

- `data-security.md`:
  - D1: every query by `merchant_id` and `store_id`.
  - D2: PIN hashed with scrypt and a per-row salt; never logged, never returned.
  - D3: attempts limited per manager and per device; failures audited.
  - D5: refunds are integer rupiah, never over the payment (database trigger).
  - Migration rules: 0047 additive, idempotent where possible, never edits 0041.
- `testing.md`:
  - T1: tests with each unit.
  - T3: failure paths: wrong PIN, lockout, replay of an approval, approval for another order or item, double refund, partial refund over the paid amount, a second partial void on one line, waste vs return.
  - T5: two merchants.
- `code.md` C1, C3: one approval check used by every command.
- `CLAUDE.md` money and ordering rules: a refund never marks anything paid; ESB already holds the order, so a post-payment void after the push is flagged for the POS, not silently changed (see open question 3).
- `frontend.md` F3 for the PIN pad (Counter targets 56/64 px).
- ADR-034 (manual refunds), ADR-050 (settings), ADR-051 (ingredients), ADR-053 (anomalies).

## Units

Four stacked PRs, each under about 1,000 lines. Migration `0047` and ADR-057 are in the first, so the later ones need no new number. Each later PR is retargeted to `main` as soon as its base merges.

1. **Schema, PIN and approvals** (PR 3a). Migration `0047_manager_pin_refund_waste.sql`:
   - `memberships`: `pin_set_at`, `pin_failed_count`, `pin_locked_until`.
   - `manager_approvals`: id, merchant, store, device, action (`void`, `cancel`, `discount`; a refund is approved as the void or cancel behind it), order, the item ids and quantities or the amount/percent it covers, reason, cashier, approver, `created_at`, `expires_at`, `used_at`.
   - `manager_pin_attempts`: device, manager, outcome, at.
   - `order_item_voids`: one row per void event: order, item, qty, reason, `wasted`, approval, by, at.
   - `ingredient_movements.void_id`, with a unique index per void event and ingredient. The old `void_once` stays: a partial void splits the line, so each void event has its own order item and the one-return-per-item index already allows a second partial void of one dish (decided in unit 1, review of #213). The check now allows `waste` rows with an order item and a void id; it is added `NOT VALID` (as in 0033) so the migration does not scan `ingredient_movements`.
   - `refunds.shift_id`, `refunds.approval_id`, `order_discounts.approval_id` (the refund's method is already on its payment).
   - `merchant_settings.discount_pin_over_percent` (default 20; 100 means "tidak pernah", 0 means "selalu") with a `store_settings` override coalesced in code.

   Server: `src/server/staff/pin.ts`, with `setOwnPin` (Studio, the signed-in staff member), and `clearMemberPin` in `staff.ts` (owner). `src/server/counter/approvals.ts`:
   - `POST counter/v1/approvals` verifies a manager's PIN for one stated action and returns a single-use approval valid for 5 minutes, bound to device, cashier, order and payload.
   - 5 wrong PINs lock that manager's PIN for 15 minutes; the device is rate-limited.
   - Every attempt is recorded.

   `requireApproval(ctx, action, payload)` is used instead of `requirePermission` for void, cancel and discount: with the permission it passes; without it, it needs a matching unused approval from someone holding the permission, and marks it used in the same transaction. Studio: "PIN persetujuan" on the staff page. ADR-057.

   Tests: `tests/manager-pin.test.ts` (hash, wrong PIN, lockout and unlock, replay, wrong order/item/amount, expired, approver without permission, other merchant).
2. **Void events, partial void, waste and the discount limit** (PR 3b).
   - `voidItems` takes `{ itemId, qty }` lines. A partial void splits the line: the voided quantity becomes its own voided row with copied customizations, so every reader that already skips voided rows stays right.
   - Every void writes an `order_item_voids` row.
   - `returnOrderIngredients` works per void event and quantity. "bahan terbuang" keeps the stock out and records `sale_void` plus `waste` for the event, so the item's food cost moves to waste; any other reason returns it, kitchen or not. Dish stock follows the same rule.
   - After the kitchen ticket, a reason code is required (no default) for void and cancel.
   - A manual discount over the store's limit needs an approval even with `order.discount`.

   Tests: `tests/counter-api.test.ts` and `tests/costing.test.ts` cases (two partial voids on one line, waste vs return, reason required, limit "selalu"/"tidak pernah"/20%).
3. **Void and cancel after payment, with refund** (PR 3c).
   - A paid order (or bill) can void lines or cancel with an approval. The refund is the drop in the total, split over the payments newest first.
   - Cash: a `succeeded` refund on the current open shift, which lowers its expected cash and shows in the shift report.
   - QRIS or EDC: a `pending` refund for Studio "Refund menunggu".
   - `refund_items` hold the lines. Payment status becomes `partially_refunded` or `refunded`. Day close and reports stay consistent.

   Tests: refund over paid refused, double refund refused, a cash refund lowers expected cash, a pending QRIS refund shows in Studio, day close totals.
4. **Counter UI** (PR 3d, after #199 is on main):
   - PIN pad sheet ("Butuh izin manajer": pick the manager, then the PIN).
   - Quantity stepper in "Batalkan item".
   - Required reason chips with "Sudah dibuat / bahan terbuang".
   - "Batalkan dan kembalikan uang" for a paid order, with the refund method shown.
   - The discount limit message.

   Playwright screenshots at 1024 and 390 px.

## Definition of Done

- [ ] A manager sets a PIN in Studio; a cashier without the permission voids, cancels or discounts after a manager enters it on Counter; wrong PINs are refused and locked out after 5; every attempt and approval is recorded with cashier, manager, item or amount and reason.
- [ ] A manual discount over the store's limit (default 20%, "selalu", "tidak pernah") asks for the PIN; Studio promos never do.
- [ ] A partial void ("1 dari 2") works twice on one line; each void is its own event.
- [ ] After the kitchen ticket a reason is required; "bahan terbuang" keeps stock out and records waste, other reasons return stock.
- [ ] A paid order can lose items or be cancelled with a refund: cash lowers the shift's expected cash; QRIS/EDC appears in "Refund menunggu"; refunds never exceed the payment; reports and day close agree.
- [ ] Failure-path tests named above exist and fail without the change.

## Verification

- `npm run check` with `TEST_DATABASE_URL`.
- `npx vitest run tests/manager-pin.test.ts tests/counter-api.test.ts tests/costing.test.ts tests/day-close.test.ts tests/studio-reports.test.ts`.
- `npm run db:migrate` twice on a copy of the seed (the migration is idempotent).
- `npm run db:types`.
- Counter screenshots for unit 4.

## Rollout

Migration `0047` runs on start (ADR-031). It is additive, and the previous image ignores the new columns and tables. The index swap is done in a way that never leaves the table without a uniqueness guard: create the new indexes first, then drop the old one. No env var. No Coolify change. Manual step: managers set their PIN in Studio before cashiers rely on it (owner). Roll back by reverting the code PRs; the migration stays (forward only).

## Owner decisions (17 Oct 2026, PM through the lead)

1. **Online-only PIN**, with three conditions:
   - Removing an item not yet sent to the kitchen, on an unpaid order, needs no PIN and works offline. The cashier needs only `order.create`, as when editing the order.
   - Staff who hold the permission and are signed in on Counter act in their own name, offline too; the action is logged and synced.
   - Offline, when a PIN would be needed, Counter says what the cashier can do: "Internet putus. Batal setelah dapur perlu manajer login di tablet ini, atau tunggu online."

   Single-use offline codes are P1.
2. **Each staff member sets their own PIN in Studio**, and the owner can clear it. The store onboarding checklist gets an "Atur PIN manajer" step (#159's card; added here after #159 is on main). When no manager of the store has a PIN, Counter says "Belum ada PIN manajer. Minta owner mengatur di Studio" at the moment the PIN is needed.
3. **"Ubah di POS".** A void or cancel after the order was pushed to ESB adds a row to a list in Studio where a manager ticks "sudah diubah". Servana's reports still record the cancellation and the refund. The missing ESB void endpoint is recorded as an assumption in `docs/DECISIONS.md`.

These add to unit 1: the `pos_followups` table in `0047`. They add to unit 3: writing the row. And they add to unit 4: the Studio list, the offline and no-PIN messages, and the onboarding step.

## Plan review

- Coherence: units 1-3 are server and Studio, unit 4 is Counter UI; together they cover every acceptance criterion and the lead's four additions.
- Feasibility: splitting a line for a partial void keeps every reader (reports, day close SQL, ESB mapping, kitchen tickets) unchanged, because they already skip voided rows; a `voided_qty` column would have touched all of them.
- Rules: refunds never mark anything paid; amounts are integer rupiah; the trigger already refuses over-refunds; approvals are bound and single use so a captured response cannot be replayed.
- Risk: touches `src/server/order` (counter orders), `src/server/staff`, `src/server/payments` (refunds) and `db/migrations`: owner sign-off and the failure-path tests above. #154 (eng-bayar) changes shift totals at the same time; unit 3 rebases on it and adds refunds to its per-method rows.

# Guest checkout and pay-at-counter fixes from QA round 0 (#164)

## Problem

QA round 0 on production found four bugs in the guest flow (#164): required name and phone are not enforced, the cart is lost on reload, a cashier-cancelled order tells the guest their payment failed, and a channel set to "Bayar di kasir" can send orders to the kitchen that Counter cannot take money for. Minor items: the 404 page is English and the guest menu and cart do not show the table. The guest, the cashier and the Owner notice when it is done. Product priority: these ship before the Studio redesign (parent #156).

## Research

- **Required fields.** `require_name` and `require_phone` exist per merchant and per store (`merchant_settings`, `store_settings`, view `effective_store_settings`; Studio fields at `src/server/settings/fields.ts:120-121`, default true in `0001_initial_schema.sql`). Nothing reads them outside Studio: `placeGuestOrder` (`src/server/order/place.ts`) saves `customer_name`/`customer_phone` as given, and checkout labels both optional (`src/lib/ordering/copy.ts:195-199`, "Opsional"). Claim holds.
- **Cart.** `OrderProvider` keeps the cart in `useState` (`src/components/ordering/OrderProvider.tsx:108`); only the language is in `localStorage`. The checkout idempotency key lives in a ref, so a reload also loses it. Claim holds.
- **Cancelled message.** `guestStatusView` (`src/lib/ordering/status-view.ts`) reads any `cancelled` + `unpaid` order as `ended` ("Pembayaran tidak berhasil"). Counter's cancel sets `payment_status` to `unpaid` (`src/server/counter/orders.ts:840`), so a staff cancel reads as a failed payment. Online payment ends write `cancel_reason = 'payment_failed'` (`PAYMENT_ENDED`, `src/server/payments/online.ts:194`), which tells the two apart. Pay-at-counter orders land on `/success`, which reads the order from memory only, so a reload shows "Belum ada pembayaran demo". Claim holds.
- **Bayar di kasir.** `saveStoreChannel` (`src/server/stores/config.ts`) saves `payment_timing` without looking at payment methods; Counter takes only enabled `cash`/`card_present` methods without a gateway, on the store's own list when it has one (`src/server/counter/payments.ts:36-64`). `checkStoreCoverage` (`src/server/payments/methods.ts:154`) guards pay-per-order channels only. Claim holds.
- **Minor.** No `src/app/not-found.tsx`, so Next's English page shows. The table code is on `entry.table` but the menu header and cart do not show it (only the table-service card does, when enabled).
- Tests: `tests/guest-orders.test.ts`, `tests/store-config.test.ts`, `tests/midtrans-payments.test.ts` (status view), e2e `e2e/order-to-crm.spec.ts`.

## Principles that apply

`code.md` C3, C5, C7; `testing.md` T1, T2, T6; `frontend.md` F1, F3, F5; `data-security.md` (merchant/store scope); `CLAUDE.md`: validate at the boundary, revalidate server-side, a cart is not a reservation, idempotency keys, accessible forms, Indonesian copy per `docs/CONTENT_STANDARDS.md`.

## Units

1. **Required name and phone**: `checkRequiredContact` in `placeGuestOrder` refuses `invalid_input` with `details.field` before anything is saved; a signed-in guest's number counts. `requiredContact` (menu.ts) feeds `tenant.contact` so checkout marks the fields "(wajib)", checks them before sending, focuses the first gap, and maps the server's refusal to the field. Test: `guest-orders.test.ts` (missing name, blank name, missing phone, both, store override). Order-focused suites switch the requirement off in their setup.
2. **Cart kept in the browser**: `src/lib/ordering/cart-storage.ts` (key per merchant, store and table; 12-hour age, assumption; validated, dropped lines for dishes or options off the menu, repriced) and the checkout key stored with it. Test: `tests/cart-storage.test.ts`.
3. **Cancelled screen**: `getGuestOrder` returns `cancellation: { by, reason }`; `guestStatusView` adds `cancelled`; status page and the live order card show "Pesanan dibatalkan" with "Alasan dari toko". Pay-at-counter orders go to `/status/{id}` so a reload keeps them. Test in `guest-orders.test.ts`.
4. **Bayar di kasir turns on cash**: `ensureCounterMethod` (`src/server/payments/counter-method.ts`), called once from `saveStoreChannel` for an enabled `pay_at_counter` or `open_bill` channel: switches `cash_at_counter` on (merchant, and the store's own list) when the store has no till method, if the actor has `payment.config` and is not limited to some stores; otherwise refuses with a message. Test: `store-config.test.ts`.
5. **Minor**: Indonesian `not-found.tsx`; table chip on the menu header and cart; service-mode chip and search hint in Indonesian and not naming dishes.

## Definition of Done

- [ ] An order without a required name or phone is refused by the server (422-class `invalid_input`) and saves nothing; checkout marks and checks the fields.
- [ ] Reloading the menu keeps the cart; the same cart sent after a reload uses the same idempotency key.
- [ ] A cashier-cancelled order shows "Pesanan dibatalkan" with the reason, live and after a reload; a payment that ended still shows the payment message.
- [ ] Saving a channel as "Bayar di kasir" leaves Counter able to take cash, or tells the user why not.
- [ ] Tests named above fail without the change; `npm run check` passes.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/guest-orders.test.ts tests/store-config.test.ts tests/cart-storage.test.ts`; the six order suites; `npm run check`; Playwright at 390 px (menu with table chip, reload keeps cart, required fields, status after reload and after cancel, 404, Studio channel save turns cash on); screenshots under `/mnt/project-files/servana-prd/fase-1/ux/`.

## Rollout

No migration. Behaviour change on deploy: every store on the default settings ("Wajib isi nama" and "Wajib isi nomor HP" on) starts requiring both at checkout, table QR included. Owners who want them optional switch them off in Studio > Pengaturan. Roll back by reverting the PR.

## Plan review

- Coherence: one unit per #164 item; item 5's shift line (#154) and Rp0 dish (#155) stay with their issues.
- Rules: the server stays the authority (required fields, prices, availability); the restored cart is repriced locally for display only and priced again by the server.
- Risk: `src/server/order` and `src/server/payments` are risky paths; failure paths are tested (refused order saves nothing; refused channel save saves nothing). Enabling cash from a channel save needs `payment.config`, the same permission as the Pembayaran page, so no one gains a power they lacked.
- Coordination: the "Bayar di kasir" method name may become "Tunai" in #154; the refusal message names it as it is today.

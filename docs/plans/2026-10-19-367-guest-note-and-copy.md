# Guest item note, notes-off field, cart note editing and guest copy (#367)

## Problem

The PM's review of the guest ORD flows found that the dish sheet lets a guest write a 200-character note the server refuses above 140, that the note field shows when the store turned notes off (and the order is then refused), that a note cannot be changed from the cart, and that the guest copy says "store" and "Lanjut ke pembayaran" where the PM wants "cabang" and "Lanjut". Guests notice: today they meet these refusals only at checkout.

## Research

- `src/components/ordering/ItemSheet.tsx:227`: `maxLength={200}`, counter `/200`.
- `src/server/order/place.ts:162`: `GUEST_LIMITS.note: 140`, applied in `parseCart` (`place.ts:291`).
- `src/server/counter/orders.ts:163`: a note when `allowNotes` is false is refused; guest placement passes `runtime.allowItemNotes` (`place.ts:706`), the store's value or the merchant's (`counter/context.ts:47`).
- The guest page gets per-store rules through `guestCheckoutRules` (`src/server/order/menu.ts:629`) into `OrderEntry`; `allow_item_notes` was not among them, so the page could not know.
- `src/components/ordering/CartExperience.tsx`: shows `line.note`, no way to change it. `src/lib/ordering/cart.ts` `sameChoices` compares the note, so two lines can become the same after an edit.
- `src/lib/ordering/copy.ts` and `reservation-copy.ts`: "Pilih store", "Daftar store", "Ganti store", "Store ini …"; `reviewPayment: "Lanjut ke pembayaran"`; checkout button `sendWithTotal` "Kirim dengan total Rp X" after a price change (`CheckoutExperience.tsx:588`).
- Existing tests: `tests/cart.test.ts`, `tests/order-menu.test.ts` (DB), e2e `order-to-crm.spec.ts` names the old buttons.

## Principles that apply

`frontend.md` F1, F3, F6; `testing.md` T1, T2, T4; `code.md`; `CLAUDE.md` Quality bar (accessible names, one-hand mobile) and Ordering rules (server stays the authority on the note).

## Units

1. **Tests first**: `tests/guest-item-note-limit.test.ts` (server: 140 passes, 141 refused, one constant), `tests/guest-item-note-dom.test.ts` (dish sheet cap and counter, hidden when off, cart edit/add/cancel, "Lanjut"), `tests/guest-checkout-copy.test.ts` (button labels, no "store" in Indonesian guest copy), `tests/cart.test.ts` (`setLineNote`), `tests/order-menu.test.ts` (`entry.itemNotes`).
2. **Implementation**: `GUEST_ITEM_NOTE_MAX` in `src/lib/ordering/guest-order.ts`, used by `GUEST_LIMITS.note` and a shared `NoteField`; `OrderEntry.itemNotes`; `setLineNote` and `updateLineNote`; cart note editor; `checkoutButtonText`; copy.

## Definition of Done

- [ ] One constant, 140, for the guest screens and the server; counter shown.
- [ ] No note field in the dish sheet or the cart when the setting is off.
- [ ] The cart edits a line's note with the same cap and counter.
- [ ] "Pilih cabang", "Lanjut", "Kirim pesanan" / "Bayar Rp X".
- [ ] Payment timeout untouched.

## Verification

`npm run lint`, `npm run typecheck`, non-DB vitest locally; DB suites (`order-menu`) in CI.

## Rollout

No migration, no env var. Roll back by reverting the PR.

## Plan review

One pass: a cart saved before the store turned notes off keeps its note and would be refused at checkout; rare, and the server still refuses, so it is noted in the PR rather than handled here.

# Checkout lines show the server's price (#389)

## Problem

QA T-ORD-3-11: the owner raised Nasi Goreng from Rp22.000 to Rp25.000 while the guest was on the cart page. At checkout the line read Rp22.000, from the browser's cart, while Subtotal and Total read Rp25.000, from the server's quote. There was no word that a price had changed.

## Research

- `CheckoutExperience.tsx` rendered each line with `getCartLineTotal(line)`, the cart's own price.
- The quote (`GuestQuote`, `place.ts`) returned totals only. `buildOrderLines` already prices every line, and `OrderLine.id` is the input id that `withLineIds` gives each cart item.

## Principles that apply

`CLAUDE.md` (prices come from the server; never invent a price), `frontend.md` F3, `testing.md` T1–T3.

## Units

1. Tests first: `tests/checkout-line-prices.test.ts` (`checkoutLineTotals`, `CheckoutItems` DOM) and `tests/guest-orders.test.ts` (DB: `lineTotals` follow a price change and add up to `subtotal`).
2. The quote returns `lineTotals`: each cart item's total with its customizations, in cart order. Checkout keeps them with the cart signature they priced and shows them through `CheckoutItems`, with "Ada harga yang berubah sejak masuk keranjang. Harga di atas sudah yang terbaru." when one moved.

## Definition of Done

- [x] Checkout lines add up to the server's subtotal once the quote is in.
- [x] A moved price is announced (`role="status"`), never shown silently.

## Rollout

No migration. An older page ignores `lineTotals`. Roll back by reverting.

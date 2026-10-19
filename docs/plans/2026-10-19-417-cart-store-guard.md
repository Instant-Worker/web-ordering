# The order carries its cart's store; the server refuses a mismatch (#417)

## Problem

QA round 2 (T-ORD-11-15, T-ORD-11-16): a checkout tab sent store A's cart to store B. This happened when another tab switched store, or when store A was switched off and a reload fell back to store B. The order body named no store, so the server used whatever store the entry cookie held at that moment. The order reached the wrong kitchen with no message (S2).

## Research

- `src/lib/ordering/guest-order.ts` `sendOrder` / `requestQuote`: the body has channel, items, contact, total and form answers, but no store.
- `src/server/order/place.ts` `findEntry`: resolves the store from the entry cookie. `staleChoice` catches a switched-off store only while the cookie still names it, and the fallback reload had already replaced it.
- The cart is already kept per store (`cartStorageKey(tenant, storeId, table)`), and the page's `entry.storeId` is the store whose cart the page shows.

## Principles that apply

`CLAUDE.md` ordering rules (validate at the boundary, revalidate before placing); `testing.md` T1–T3; `frontend.md` F3 (a clear message).

## Units

1. Tests first: `tests/order-store-guard.test.ts` (request bodies, parsing, `checkCartStore`, copy) and `tests/guest-orders.test.ts` (DB: the quote and the order are refused for another store and nothing is saved; the same cart with its own store is placed there).
2. `storeId` in the quote and order bodies from `entry.storeId`. `parseCart` reads it as an optional uuid. `checkCartStore` runs right after `findEntry` in `quoteGuestOrder` and `placeGuestOrder` and throws `store_changed` (409). The guest copy is "Cabang pesananmu berganti di tab lain. Muat ulang halaman, lalu periksa keranjang sebelum mengirim."

## Definition of Done

- [x] An order or quote for a cart from another store is refused with `store_changed`, and nothing is saved.
- [x] The page always sends its store. A body without one (a page loaded before this change) is checked by the cookie alone, as before.

## Verification

Lint, typecheck, and the guest, cart and checkout suites locally. DB suites run in CI.

## Rollout

No migration. Pages loaded before the deploy send no store and keep the old behaviour until they reload. Roll back by reverting.

## Plan review

The table is not sent. A table QR's cart is keyed by table too, but a table switch in another tab already goes through `table_unavailable` / the table cookie, and the issue's failing case is the store. Left for #390, which handles carts across tabs.

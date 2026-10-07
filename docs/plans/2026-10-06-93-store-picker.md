# Guests pick the nearest store from the merchant's link (#93)

## Problem

A merchant with several stores (Nostro: Tebet, Cafe Indy Bintaro, RSPI) shares one brand link, `/order/<merchant>`. Today that link opens the first store by code, so a guest cannot choose where to order. The owner asked that a store's own link shows that store at once, while the brand link lets the guest pick the nearest store, as Nostro's ESB web ordering does.

## Research

- `src/server/order/menu.ts` `parseEntryRequest` reads `?t=` (table QR) and `?store=<code>&channel=takeaway`; `?store=<code>` alone is the plain link.
- `resolveEntry` (same file) opens the first store by code for the plain link, with the channels that need no table.
- `src/app/order/[tenantSlug]/route.ts` keeps the parsed link in the `servana_entry` cookie; every guest page and order placement (`src/server/order/place.ts`) re-resolves it, so a new entry kind is checked the same way everywhere.
- `stores.lat`, `stores.lng`, `stores.address` and `stores.cover_url` exist (`0001_initial_schema.sql`, `0013_merchant_brand.sql`); no migration needed.
- Tests: `tests/order-menu.test.ts` (entry parsing and the PostgreSQL menu suite), `tests/order-entry.test.ts` (route).

## Principles that apply

`frontend.md` F1–F5 (brand variables, accessibility, motion, screenshots), `code.md`, `testing.md`, `data-security.md` (every query scoped by `merchant_id`).

## Units

1. **Picked-store entry**: `?store=<code>` without a channel becomes `{ kind: "chosen" }`, kept in the cookie as `c:<code>`. `resolveEntry` opens that store with the plain link's channels and reports `canSwitchStore`; `loadOrderPage` sets `needsStoreChoice` for the plain link at a merchant with several active stores. Tests in `tests/order-menu.test.ts`.
2. **Store picker page**: `/order/<merchant>/stores` lists active stores (`src/server/order/stores.ts`), with open/closed/menu-only state. "Urutkan dari yang terdekat" asks for location only on tap and sorts with `src/lib/ordering/distance.ts`; without location the list still works. The menu page redirects there when `needsStoreChoice`. Tests in `tests/order-store-distance.test.ts` and `tests/order-menu.test.ts`.
3. **Header switch**: the menu header shows the store name as a "Ganti store" link when the guest came through the brand link.

## Definition of Done

- [ ] Brand link with several stores opens the picker; one store goes straight to the menu.
- [ ] Picking a store opens its menu with its name in the header and a way back to the picker.
- [ ] Table QR and takeaway links skip the picker.
- [ ] Sorting by distance works with location and the list works without it.

## Verification

`npm run check`; `TEST_DATABASE_URL=… npx vitest run tests/order-menu.test.ts`; phone-width screenshots of the picker and the header.

## Rollout

No migration or env var. Stores need `lat`/`lng` for distance sorting; stores without them are listed after the rest. Roll back by reverting the PR.

## Plan review

Checked that placement re-resolves the cookie through `resolveEntry`, so a picked store prices and places orders at that store; a store turned off since falls back to the first store, as a rotated table QR does.

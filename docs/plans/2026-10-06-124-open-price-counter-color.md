# Open-price dishes and button colours on Servana Counter (#124)

## Problem

ESB lets a cashier sell an "open price" menu (the price is typed at the till, within limits) and colour the till's menu buttons. Servana has neither. The owner asked for both, in Studio and Counter: a dish marked "harga terbuka" is sold only on Counter, the cashier types its price within the dish's minimum and maximum, the server checks it and the permission, and the price reaches the order line, the totals, the receipt and the ESB push. Servana Order never shows such a dish and its API refuses it. A dish can also get a button colour on Counter, with the text colour picked for contrast and Studio refusing a colour that cannot reach it. Cashiers and merchant staff notice.

## Research

- Dishes have no price mode or colour today: `src/server/db/types.ts` `Dishes` (base_price, kind, sku, plu, track_stock only).
- Counter loads the menu once per order with `loadCatalog` (`src/server/counter/catalog.ts:59`) and prices every line in `buildOrderLines` (`src/server/counter/orders.ts:121`): online the price is always the menu's (`unitPriceOf`, `orders.ts:139`); offline it is the device's `unitPrice`. The item parser already accepts `unitPrice` (`src/server/counter/commands.ts:91`).
- `createOrder` (`orders.ts:309`) checks `order.create`, and `order.discount` when discounts are sent; totals come from `computeOrderTotals` over the line totals (`src/server/pricing/order-pricing.ts:110`), so a correct line total is all pricing needs. No change in `src/server/pricing`.
- Guests use the same builder: `prepareGuestOrder` (`src/server/order/place.ts:483`) calls `buildOrderLines` with server-made line ids and no prices. The guest menu reads dishes in `loadMenuSnapshot` (`src/server/order/menu.ts:302`).
- The ESB push reads `order_items.unit_price`/`line_total` (`src/server/pos/jobs.ts:184`), flattens them (`src/server/pos/flatten.ts:133`) and maps them in `toEsbOrder` (`src/server/pos/esb/adapter.ts:57`). The menu push sends `price: dish.basePrice` (`flatten.ts:113`, `adapter.ts:85`), which for an open-price dish would tell ESB a fixed price that Counter does not charge.
- The receipt prints each line's stored `unit_price` (`src/server/counter/printing.ts`), so it follows the order line.
- Permissions: there is no price-override permission. `order.discount` ("Beri diskon manual dengan alasan") is the closest, but typing a price is not a discount and the Kasir starter role lacks it. Permissions live in the `permissions` table (`0007_counter_api.sql:66`), roles pick from it (`src/server/staff/roles.ts`), and Studio's role page lists the table, so a new code appears there by itself.
- Contrast: `src/lib/brand/palette.ts` already has `normalizeHex`, `contrast`, `textOn` (white or #1b1a18) and `AA_TEXT`. With those two text colours, mid-tones (for example #808080, best 4.39:1) do not reach 4.5:1, so a refusal rule has real cases.
- Counter's grid is `src/components/counter/PosScreen.tsx`, the dish sheet `DishSheet.tsx`, the cart maths `src/lib/counter/cart.ts` (mirrors the server). Counter's web app sends orders online only; offline orders arrive through sync with `unitPrice` (docs/COUNTER_API.md).
- Tests: `tests/counter-api.test.ts` (Counter end to end), `tests/guest-orders.test.ts`, `tests/pos-flatten.test.ts`, `tests/esb-adapter.test.ts`, `tests/menu-validation.test.ts`, `tests/brand.test.ts`.

## Principles that apply

`data-security.md` D1 (merchant scoping, two-merchant test), D2 (forward-only, additive migration 0038), D3 (integer rupiah), D7 (ESB fields stay assumptions). `testing.md` T1, T3 (refusals: no permission, out of range, missing price, guest API), T5. `code.md` C4, C5 (reuse palette helpers and the shared line builder). `frontend.md` F3 (contrast, names, keyboard), F5 (screenshots). CLAUDE.md: prices revalidated on the server, ESB adapter mapping tested.

## Units

1. **Schema and permission**: migration `0038_dish_open_price_counter_color.sql` adds `dishes.is_open_price`, `open_price_min`, `open_price_max` (a check keeps the range whole, item dishes only, within Rp100 juta) and `counter_color` (`#rrggbb`), and the permission `order.open_price`, granted to every role that already holds `order.discount` (so Owner and Manajer toko keep the same price powers) and to the Manajer toko starter role. `npm run db:types`.
2. **Studio rules and service**: `parseOpenPriceRange` and `parseCounterColor` in `src/server/menu/validation.ts`; `buttonColors`/`isReadableButtonColor` in `src/lib/counter/button-color.ts` on top of the palette helpers; `saveDishCounterSettings` in `src/server/menu/service.ts` (merchant-scoped, audited, the open-price part needs `menu.price`). Tests: `tests/open-price.test.ts` (pure) and its PostgreSQL suite with two merchants.
3. **Counter and guest server rules**: `loadCatalog` reads the new fields; `buildOrderLines` takes the typed price for an open-price dish (required, integer, within the range when online) and refuses the dish when `allowOpenPrice` is false; `createOrder` requires `order.open_price` when a line has an open price; the snapshot sends `openPrice` and `buttonColor`; `place.ts` passes `allowOpenPrice: false`; the guest menu leaves open-price dishes out. Tests: PostgreSQL suite (order line, totals, receipt text, permission, range, guest menu and guest API).
4. **ESB mapping**: the menu push is unchanged. ESB's field for an open-price menu is not known and `toEsbMenu` sends no free-text field (only `menuCode`, `name`, `price`, `extraGroups`) to carry the range in, so the dish goes like any other with its base price, with an ASSUMPTION comment in `toEsbMenu`. The order push already carries the typed unit price. Tests: `tests/open-price.test.ts` asserts the exact menu payload and the order line price.
5. **Counter UI**: open-price tiles show the range and open the dish sheet with a price field; the cart keeps the typed price per line and prices it like the server; coloured tiles use the picked text colour; a cashier without the permission sees the tile disabled with the reason. Tests: cart maths in `tests/open-price.test.ts`.
6. **Studio UI**: a "Di Servana Counter" panel on the dish page (switch, min and max, colour with live preview and contrast verdict); the menu list shows "Harga terbuka" with the range instead of the base price.
7. **Evidence**: build, drive Studio and Counter with Playwright, screenshots and `manual-test.md` in `/mnt/project-files/servana-gap/harga-terbuka/`.

## Definition of Done

- [ ] Studio marks a dish as open price with a min and max (item dishes only, min ≤ max, integer rupiah) and gives it a button colour; a colour below 4.5:1 with both text colours is refused, and the preview warns before saving.
- [ ] Counter asks for the price when an open-price dish is added; the server refuses a missing, out-of-range or non-integer price and a cashier without `order.open_price`.
- [ ] The typed price is the order line's unit price, is in the totals, on the receipt and in the ESB order payload.
- [ ] Servana Order's menu leaves open-price dishes out and its quote and place API refuse them.
- [ ] Counter tiles use the chosen colour with the automatic text colour.
- [ ] Tests above exist and fail without the change.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`; `npm run build`; Playwright screenshots (390 px for Counter and Studio, desktop for Studio).

## Rollout

Migration 0038 is additive (new nullable or defaulted columns, a new permission row and grants); the previous app version ignores them. No env vars. After merge, owners who want cashiers without `order.discount` to sell open-price dishes add `order.open_price` to that role in Studio (Staf → Peran). Roll back by reverting the PR; the columns stay unused.

## Plan review

- Coherence: units 1–6 cover each acceptance line; unit 3 is the server gate the UI in 5 relies on.
- Feasibility: the shared `buildOrderLines` is the one place both Counter and guests price lines, so one option covers both; pricing needs no change because totals are computed from line totals.
- Rules: prices revalidated on the server at placement (online range check); integer rupiah through the existing `rupiah` parser; ESB fields marked as assumptions.
- Risk: touches `src/server/order` (one option in `place.ts`, one filter in `menu.ts`), `src/server/pos` (a comment only) and `db/migrations`. Failure paths are tested. Offline orders keep the device's price as they do for every dish (the sale already happened), but still need the price and the permission. At sync a price outside the range is never changed or refused: migration 0038 also adds `order_items.open_price_min/max` (the range when sold), `createOrder` writes a `settings_audit_log` row for such lines, and Counter's order screen marks them. Tested in `tests/open-price.test.ts`.

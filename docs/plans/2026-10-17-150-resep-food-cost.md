# Recipes (BOM), ingredient stock and automatic food cost (#150)

## Problem

Owners cannot see what a dish costs to make or how much of each ingredient was used. Servana tracks only finished-dish stock. The issue asks for ingredients per merchant (name, unit, purchase cost in integer rupiah) with stock per store and stock-in/adjustment entries; a recipe per dish and optional ingredient lines per customization option; food cost per dish in rupiah and as a share of the price in the menu list and dish editor, with dishes without a recipe marked and never shown as 0%; ingredient stock taken once per order when it is paid (or completed, for pay at counter) and given back on void or cancel. Owners and store managers notice it in Studio; issue #151 (profit and loss per store) builds on the food cost this produces.

## Research

What the code does today:

- Finished-dish stock: `store_stock` and `stock_movements` (`db/migrations/0001_initial_schema.sql:444-470`), quantities `numeric(12,3)`, a trigger `apply_stock_movement()` keeps `store_stock.qty_on_hand` in step with every inserted movement. The comment at line 444 says "Resep/bahan baku belum." The claim in the issue holds.
- Studio stock: `src/server/menu/stock.ts` (list, record in/out/count, settings) and `src/app/admin/(app)/m/[merchant]/stock/page.tsx` + `actions.ts`, permission `stock.manage`. The dish editor's stock section is `src/app/admin/(app)/m/[merchant]/menu/[dishId]/page.tsx:1029-1082`; the menu list row is `DishRow` in `menu/page.tsx:19-50`.
- Counter stock: `src/server/counter/stock.ts`. `recordSaleStock` takes dish stock when Counter creates an order; `returnVoidedStock` (line 68) gives it back once per item (it nets the item's movements and skips items already returned). It is called from `voidItems` (`src/server/counter/orders.ts:761`) and `cancelOrder` (`:837`).
- Paid moments. An order's `payment_status` becomes `paid` in exactly two places:
  1. `applyProviderStatus` in `src/server/payments/online.ts:382-389` (a verified gateway payment), which then calls `takeOrderStock` (`src/server/payments/settlement.ts:64`) under the order lock (`lockOrderForPayment`);
  2. `settle` in `src/server/counter/payments.ts:173-200` (cash/EDC at Counter, for an order or a whole table bill), which calls `takeOrderStock` only for orders still `pending_payment` (the others took dish stock when they were placed).
- Completed. An order becomes `completed` only after it is paid: `src/server/counter/kitchen.ts:63` (`served && payment_status === 'paid'`) and `counter/payments.ts:194` (after `settle`). So "completed for pay at counter" is always preceded by the `settle` paid moment; hooking the two paid moments covers it.
- Void and cancel after payment. `assertChangeable` (`counter/orders.ts:714-723`) refuses a void, discount or cancel once the order has a payment that is not fully refunded. So today ingredients deducted at payment are never voided afterwards. The restoration still has to exist and be wired into `voidItems`/`cancelOrder` (the issue asks for it, and the rule can change), and it must be a no-op for an order that was never deducted. Refunds (`src/server/payments/refunds.ts`) do not change the order or its items; food that was made is not put back, so a refund does not restore ingredients.
- Customization options are dishes: `customization_options.child_dish_id` (`0001:362-374`); an option chosen in an order is an `order_items` row whose `dish_id` is the child dish, with `qty` already multiplied by the parent's units (`counter/orders.ts:203`, `qty = selection.qty * parentUnits`). So a recipe keyed by dish covers option ingredient lines ("extra shot") with one rule.
- Reports: `src/server/reports/scope.ts` (`ReportScope`, `ordersWhere`) and `sales.ts` (`COUNTED`) define "the orders of a period": business dates in range, merchant and store limit, status not `pending_payment`/`expired`/`cancelled`. The costing report reuses them so #151 adds the same orders up.
- Seeds: `scripts/db-seed.mts` runs `db/seeds/*.sql` then `seedDemoMenu` (`scripts/seed-demo-menu.mts`), which loads the Nostro demo menu once. A demo-recipe step fits the same pattern.
- Types: kysely-codegen maps `int8` to `Int8 = ColumnType<string, bigint | number | string, ...>` (`src/server/db/types.ts:12`), so bigint columns read as strings.

Existing tests: `tests/studio-stock.test.ts` (Studio stock against PostgreSQL), `tests/midtrans-payments.test.ts` (online paid moment, Counter cash after an abandoned payment, void and cancel at Counter; asserts dish stock with `stockOnHand()`), `tests/counter-operations.test.ts`, `tests/db-migrations.test.ts` (checksums).

## Principles that apply

- `data-security.md` D1 (merchant/store scoping, composite FKs), D2 (forward-only migration `0041`, `npm run db:types`), D3 (integer rupiah; quantities in integer milli-units; no JS floats for money), D5 (idempotent deduction and restoration).
- `code.md` C1, C3, C4 (thin server actions over `src/server/costing`), C5 (reuse `ReportScope`/`ordersWhere`, `parseRupiah`, `ActionForm`, the stock trigger pattern), C7 (glossary: ingredient, recipe line).
- `testing.md` T1, T3 (duplicate deduction, restore twice, void before payment, other merchant's data, bad input), T5 (Nostro-shaped seed), T6 (database suites run).
- `frontend.md` F3 (accessible names, keyboard, focus), F5 (screenshots at 390 px), F6 (no invented food facts: demo seed only, labelled "(demo)").
- `CLAUDE.md`: integer rupiah, merchant scoping, no edit to applied migrations, terms in `docs/GLOSSARY.md`, Indonesian copy per `docs/CONTENT_STANDARDS.md`.

## Decisions (ADR-051)

- **Units and quantities.** An ingredient has one base unit: `g`, `ml` or `pcs`. Every quantity (recipe line, stock, movement) is a `bigint` count of thousandths of that unit (`*_milli`): 18 g is `18000`, half a piece is `500`. Staff type "18" or "0,5"; the parser works on the string and never goes through a float.
- **Purchase cost.** Stored as a pack: `pack_cost` integer rupiah for `pack_qty_milli` of the unit ("Rp250.000 per 1.000 g"), which is how staff buy. A rupiah-per-unit integer would round cheap ingredients to 0 or 1 (Rp0,4 per ml of water, Rp12 per g of salt) and lose the real price. The cost of a quantity is `round(qty_milli × pack_cost / pack_qty_milli)`, computed exactly (BigInt in TypeScript, `numeric` in SQL) and rounded half up to whole rupiah once per recipe line or movement.
- **Food cost of a dish** is the sum of its rounded recipe lines. A dish with no recipe line has no food cost (`null`), shown as "Belum ada resep", never 0%. The share of the price is basis points, `round(cost × 10000 / price)`, shown with one decimal; a price of 0 shows the rupiah cost only.
- **Customization options**: an option's ingredient lines are the recipe of the option's child dish (a modifier dish). One rule for every order item. Limit: a modifier dish shared by several groups has one recipe everywhere.
- **Deduction**: at the two paid moments, in the same transaction and under the same order lock as `takeOrderStock`, `takeOrderIngredients(trx, orderId)` inserts one `sale` movement per (order item, ingredient) from the current recipes and costs, for items not voided. Once per order: skipped when the order already has a `sale` ingredient movement, and a partial unique index on `(order_item_id, ingredient_id) WHERE type = 'sale'` backs it up. Never refused: the guest has paid; stock may go negative until counted.
- **Restoration**: `returnOrderIngredients(trx, orderId, itemIds)` puts back, per (item, ingredient), what the item still has out (net of its movements), with the same value, once (`sale_void` partial unique index). Called next to `returnVoidedStock` in `voidItems` and `cancelOrder`.
- **Ledger and balance**: `ingredient_movements` (types `stock_in`, `waste`, `stock_out`, `opname`, `sale`, `sale_void`) with a signed `value` in rupiah; a trigger keeps `ingredient_stock.qty_on_hand_milli` in step, as `apply_stock_movement` does for dishes.
- **Costing contract for #151** (`src/server/costing/report.ts`):
  - `foodCostSummary(db, scope: ReportScope, filter: ReportFilter)` → `{ total: { foodCost, costedItems, uncostedItems }, stores: { storeId, foodCost, uncostedItems }[], dishes: { dishId, name, qty, foodCost, uncostedQty }[] }` over the same orders as the sales report (`ordersWhere` + `COUNTED`). Food cost is what was actually deducted: `-sum(value)` of the order items' `sale` and `sale_void` movements, valued at the cost when the order went to the kitchen. An item counted as a sale with no movement (no recipe at that moment) is "uncosted", reported, not treated as 0.
  - `foodCostItems(db, scope, filter, { limit, offset })` → per order item `{ orderItemId, orderId, storeId, businessDate, dishId, name, qty, foodCost | null }`.
  - `dishFoodCosts(db, merchantId, dishIds?)` → standard cost from current recipes: `Map<dishId, { foodCost: number | null; lines: number }>`.
- **Permissions**: ingredients and their stock need `stock.manage`; editing a recipe needs `menu.write`; seeing costs needs `stock.manage` or `report.read`.

## Units

Two stacked PRs (the whole change is over 1,000 lines).

**PR 1 (`claude/prd-phase-1-pun4sw-resep`): schema, costing and deduction**

1. **Migration `0041_ingredients_recipes.sql`** + `npm run db:types`: `ingredients`, `recipe_lines`, `ingredient_stock`, `ingredient_movements`, the balance trigger, partial unique indexes, composite merchant FKs. Proved by `tests/costing.test.ts` (constraints: other merchant's ingredient refused, sale twice refused by the index) and `tests/db-migrations.test.ts`.
2. **`src/server/costing/quantity.ts`** (pure): `parseQuantity`, `formatQuantity`, `costOf`, `foodCostShare`. Proved by `tests/costing-quantity.test.ts` (comma decimals, thousands dots, more than 3 decimals refused, huge values, exact BigInt rounding at the half, share in basis points, null for no recipe / zero price).
3. **`src/server/costing/deduction.ts`** + hooks in `payments/online.ts`, `counter/payments.ts` (`settle`), `counter/orders.ts` (`voidItems`, `cancelOrder`). Proved by `tests/costing.test.ts` (deduct once, second call no-op, voided item skipped, restore once, restore of a never-deducted order is a no-op, store and merchant on the rows) and by assertions added to `tests/midtrans-payments.test.ts` (online paid and Counter cash both deduct, duplicate notification does not).
4. **`src/server/costing/report.ts`**: `dishFoodCosts`, `foodCostSummary`, `foodCostItems`. Proved by `tests/costing.test.ts` (period, store scope, other merchant excluded, uncosted counted, void netted).
5. **Docs and seed**: ADR-051 in `docs/DECISIONS.md`, glossary rows (ingredient, recipe line, food cost), demo ingredients and recipes for four Nostro demo dishes in `scripts/seed-demo-recipes.mts` called from `db-seed.mts`, every name labelled "(demo)".

**PR 2 (stacked on PR 1): Studio UI**

6. **`src/server/costing/ingredients.ts`**: list with on-hand per store, create/update/archive ingredient, record stock (in, out/waste, count), and recipe read/save (replace all lines; ingredient must be the merchant's; dish must be the merchant's). Proved by `tests/costing-studio.test.ts`.
7. **Studio pages**: `stock/ingredients` page ("Bahan & resep": ingredient list, add/edit, stock entry per store, recent history), link from the stock page; recipe editor section in the dish editor (items and modifiers) with line cost, total and share; food cost badge in the menu list (`Food cost 31,2%` or `Belum ada resep`). Telemetry actions added to the catalogue. Screenshots at 390 px and desktop.

## Definition of Done

- [ ] Ingredients per merchant with name, unit, purchase cost in integer rupiah; stock per store with stock-in, out/waste and count entries (PR 2 UI; PR 1 schema).
- [ ] Recipe per dish, and ingredient lines per customization option through its modifier dish.
- [ ] Food cost per dish in rupiah and % of price in the menu list and dish editor; a dish without a recipe reads "Belum ada resep", never 0%.
- [ ] An order deducts ingredients once per item when it goes to the kitchen (placed pay-at-counter/open-bill order, or verified online payment); restored once on void/cancel. (Moment changed by product, see "Changes during the build".)
- [ ] Every query scoped by `merchant_id` and `store_id`; composite FKs refuse cross-merchant rows.
- [ ] Tests for quantity/cost arithmetic (integer), idempotent deduction, void restoration; each fails without the change.
- [ ] `foodCostSummary`/`foodCostItems`/`dishFoodCosts` contract documented in ADR-051 for #151.

## Verification

- `npx vitest run tests/costing-quantity.test.ts`
- `TEST_DATABASE_URL=postgres://ordering:ordering@localhost:5432/ordering_resep_test npx vitest run tests/costing.test.ts tests/midtrans-payments.test.ts tests/db-migrations.test.ts tests/studio-stock.test.ts`
- `flock …/build.lock npm run check` with `TEST_DATABASE_URL` set.
- PR 2: screenshots of the ingredients page, dish recipe section and menu list at 390 px and desktop under `/mnt/project-files/servana-prd/fase-1/resep/`.

## Rollout

- Migration `0041` only adds tables, a trigger and indexes; the previous app version keeps serving (it never reads them). Applied on start (ADR-031).
- No env vars, no Coolify change. Nothing deducts until a merchant enters recipes, so the change is invisible to merchants who do not use it.
- Roll back: revert the PR through a new PR; the tables stay (forward-only) and are unused.
- Manual steps: none.

## Changes during the build

- **Deduction moment** (product decision on QA-150-08, `servana-qa/pertanyaan-product.md`): ingredients go when the order goes to the kitchen, for every way of paying, not only when it is paid. Hooks added in `placeGuestOrder` (after `recordGuestSaleStock`) and Counter `createOrder` (after `recordSaleStock`); the online and settle hooks stay. Void and cancel now matter for unpaid placed orders, and `tests/counter-api.test.ts` proves the return.
- **Idempotency per order item** instead of per order, because a placed order and its settle both call the deduction, and an item must never take twice. Tests: `tests/costing.test.ts`, the resent notification in `tests/midtrans-payments.test.ts`, the double void in `tests/counter-api.test.ts`, nested option quantities in `tests/guest-orders.test.ts`.
- **Store purchase prices** (approved f1-resep design): costs use the store's last purchase price, else the merchant's, and every price carries its date. Migration `0041` (not yet merged, so still editable) gains `ingredient_store_prices` and `ingredients.price_updated_at`; `takeOrderIngredients` and `dishFoodCosts` read the store price first. Test: the store-price case in `tests/costing.test.ts`.
- **Review of PR #161** (Hermes): a void or cancel gives back only items not yet sent to the kitchen (`kitchen_printed_at` on the item or its parent), since food the kitchen had was made; a scheduled order takes its ingredients when `releaseScheduledKitchenTickets` claims it, not at placement, so it is valued at the day's prices. Offline Counter sales already go through `createOrder` on replay; `tests/counter-api.test.ts` now asserts it. SQL and TypeScript rounding are held equal by a test. Tests: `tests/costing.test.ts`, `tests/preorder-orders.test.ts`, `tests/counter-api.test.ts`.
- "Bahan terbuang" on a cancel (record as waste, not returned) needs Counter to send the reason; left to the waste feature (P14).

## Plan review

- Coherence: units 1-5 give the data and the rules; 6-7 give what the issue's Studio criteria ask. The DoD maps one-to-one to the acceptance criteria.
- Feasibility: the two paid moments and the two void moments were found in the code; all four already hold the order lock, so the once-per-order check cannot race. The `settle` hook runs for every settled order, not only `pending_payment` ones, because ingredients are taken at payment while dish stock for other orders was taken at placement.
- Rules: money is integer rupiah, costs computed exactly and rounded once per line; scoping by merchant through composite FKs and every query; the migration is new and forward-only. A refund does not restore ingredients (food was made): written in ADR-051 so it is a decision, not an omission.
- Risk: touches `db/migrations` and one line each in `src/server/payments/online.ts` and `src/server/counter/payments.ts`. Failure paths tested: duplicate notification, deduction twice, restore twice, restore without deduction, archived ingredient, other merchant. A deduction failure would roll back the payment transaction, so the SQL is a single insert-select with no client-side arithmetic; an order whose recipes reference archived ingredients simply skips them (archive removes recipe lines).
- Finding applied: first draft deducted at "completed" as well; research showed completed always follows paid, so a second hook would only add a path that never runs. Removed.

# Guest item sheet: customizations at every level (#364)

## Problem

A guest sees only the first level of a dish's customizations. The server checks every level up to the merchant's `max_modifier_depth`, so a dish with a required second-level group cannot be ordered from Servana Order: the page sends no choice and the quote refuses the cart. Multi-level customizations are an owner requirement. Nostro does not use them yet; the next merchants will. When this is done, picking an option with its own groups opens those groups under the option, and the order goes through at the price the page showed.

## Research

- The guest menu loads groups only for top-level dishes: `customization_groups ... where("parent_dish_id", "in", dishIds)` and options joined on that (`src/server/order/menu.ts:457-481`). Option rows do not select `child_dish_id`, so nothing below level 1 can be found.
- The menu types are flat: `ModifierOption` has no groups and `SelectedModifierOption` no parent (`src/types/ordering.ts:153-167, 224-230`).
- `cartItems` sends every selected option at level 1 with `qty: 1` (`src/lib/ordering/guest-order.ts:17-24`).
- The server recurses: `addOptions` reads the groups of each option's child dish, enforces min/max at each level and throws past `opts.maxDepth` (`src/server/counter/orders.ts:213-275`). Each option line is `qty = selection.qty * parentUnits`, `lineTotal = unitPrice * qty` (`orders.ts:238-256`). With `qty: 1` on every option, the per-unit price is the dish price plus every selected delta at every level, so the client's flat sum stays correct.
- `maxDepth` is `merchant_settings.max_modifier_depth` (`src/server/counter/context.ts:48`), default 5, 1 to 10 (`db/migrations/0001_initial_schema.sql:123`). A trigger keeps the menu itself within that depth and free of loops (`0001_initial_schema.sql:380-420`).
- The guest parser rejects a fifth level: `GUEST_LIMITS.depth: 4` and `parseOptions(..., depth)` throws when `depth > 4`, even for an empty array (`src/server/order/place.ts:162, 199-211`). The schema default allows 5. So the page must leave `options` out when an option has no children, and the limit moves to 5.
- Saved carts (`src/lib/ordering/cart-storage.ts`) and language switching (`src/lib/ordering/menu-locale.ts`) look options up in `item.modifierGroups` only; `repriceCartLines` and `sameChoices` too (`src/lib/ordering/cart.ts`).
- Counter's web item sheet already nests: `Group` renders `Groups` for each pick's child dish under `.c-nested`, and `pickProblems` recurses (`src/components/counter/DishSheet.tsx:236-252`, `src/lib/counter/cart.ts:111-133`). No change needed there.
- Existing tests: `tests/cart.test.ts` (rules and totals), `tests/cart-storage.test.ts`, `tests/menu-locale.test.ts`, `tests/order-menu.test.ts` (DB: menu shape and option prices).

## Principles that apply

- `CLAUDE.md` ordering rules: eligibility and min/max are resolved on the server from the database menu; the page only shows what the menu carries.
- `code.md`: external data validated at the boundary (the stored cart's new field).
- `frontend.md` F1, F3, F4, F5.
- `testing.md` T1, T3 (customization rules on the money path), T4, T6.

## Units

1. **Menu tree on the server.** `src/server/order/menu-tree.ts` (pure): builds `ModifierGroup[]` for a dish from group and option rows, level by level, up to the depth the guest may send. An option whose own required group cannot be completed, or lies past that depth, is left out, so its parent decides availability as level 1 does today. `loadMenuSnapshot` loads groups and options level by level. `GUEST_MAX_DEPTH = 5` in `src/lib/ordering/guest-order.ts`, used by `GUEST_LIMITS`. Tests: `tests/nested-customizations.test.ts` (pure) and a case in `tests/order-menu.test.ts` (DB).
2. **Guest cart model.** `ModifierOption.modifierGroups?`, `SelectedModifierOption.parentOptionIds?`. `src/lib/ordering/customization.ts`: selection keys per path, toggling that clears an option's children, recursive validation and resolution, `findSelectedOption`. `cartItems` sends the tree; `sameChoices`, `repriceCartLines`, `restoreCart`, `localizeMenu`/`localizeCartLines` follow paths. Tests: the 3-level client/server agreement through `buildOrderLines`, deselect clears children, required child blocks, old carts restore, 5 levels parse and 6 do not.
3. **Item sheet.** `src/components/ordering/CustomizationGroups.tsx` renders a group and, under each picked option with groups, its child groups stepped in, inside a labelled group. `ItemSheet.tsx` changes only in its customization section. CSS in `globals.css`, motion tokens, reduced motion via `motion.css`.

## Definition of Done

- [ ] The guest menu carries child groups to the merchant's depth (at most 5).
- [ ] Picking an option shows its groups under it; deselecting or replacing it clears them.
- [ ] A required child group blocks "Tambah" with the level-1 message and focus.
- [ ] Client and server totals agree for a 3-level example (test).
- [ ] Carts saved before the change restore unchanged.
- [ ] Counter's sheet checked: it already nests.

## Verification

`npm run lint`, `npm run typecheck`, `npx vitest run` for the non-DB suites; DB suites (`order-menu`, `guest-orders`) in CI. Phone-width screenshots of a nested dish in the PR.

## Rollout

No migration, no env. Menus without nested groups produce the same JSON as before (options without children carry no `modifierGroups`), so Nostro sees no change. Roll back by reverting the PR.

## Plan review

- Coherence: units 1-3 cover each Definition of Done item; Counter needs no unit.
- Feasibility: the server's `buildOrderLines` is pure over a `Catalog`, so the agreement test can run without a database.
- Rules: the page never decides eligibility; the server still refuses anything the menu does not allow. Prices stay integer rupiah and the client sum matches the server's `qty * parentUnits` only because the page always sends `qty: 1`; the test pins that.
- Risk: touches `src/server/order` (menu loading, one parser limit). Failure paths tested: missing required child, too deep, unavailable child option, deselection.
- Changed after review: `options` is omitted for a childless option, because the parser throws on an empty array past its depth.

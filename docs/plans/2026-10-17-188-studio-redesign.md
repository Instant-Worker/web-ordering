# Studio redesign from the persona tests: navigation, today's sales, labels, reports, stock, invite and store prices (#188)

## Problem

The blind persona tests (r1: Bayu, Sari) got lost in Studio's flat list of 19 sections, could not find today's sales from the home page, met English and code words on staff screens ("dish", "Toko", "promotion", "Penutupan"), could not compare stores side by side, could not mark an item sold out from the Stok page, invited staff with "Semua toko" switched on without noticing, and had to set a store's price once per channel. Issue #188 lists the approved fixes (design: `/mnt/project-files/servana-design/README.md`, "Navigasi Studio" and "Keputusan product"). Owners and store managers notice it on every Studio page, at 390 px and on desktop.

## Research

- **Navigation.** `src/app/admin/(app)/m/[merchant]/layout.tsx:22-50` builds one flat list of items by permission, including "Mulai" (`/setup`, line 25), "Toko", "Order", "Penutupan", "Staf" and "QR". `src/components/admin/StudioNav.tsx` renders it as one `<ul>`: a sideways-scrolling row under 960 px and a sticky column above (`src/app/admin/studio.css:111-260`, edge fade at 2258-2267). The platform console uses the same component with its own flat list (`src/app/admin/(app)/platform/layout.tsx:10-18`). No test or e2e spec clicks a nav label (grep of `tests/` and `e2e/`).
- Sticky save bars sit at `bottom: 12px` (`studio.css:630-632` `.studio-sticky-save`, `5308-5310` `.studio-banner-savebar`; `admin.css:387-389` `.admin-import-save` at 0). A fixed bottom bar would cover them, so they need the bar's height added.
- **Reservations** exist only per store (`stores/[storeId]/reservations/page.tsx`, `store.read`); there is no merchant-level page for the "Reservasi" item. **Closures** (`closures/page.tsx:10,64`) is titled "Penutupan".
- **Ringkasan** (`page.tsx`) shows `PerformanceCard` from `homePerformance` (`src/server/reports/performance.ts:139-150`), whose period ends yesterday. The sales report reads `from`/`to`/`store` (`src/server/reports/filters.ts:71-85`), and `todayFor` gives the business date at the viewer's stores (`scope.ts:60`). So "today" is a link `sales?from=D&to=D`, and the card's numbers can come from one query over `ordersWhere` + `COUNTED` (`sales.ts:21`). The onboarding checklist card on Ringkasan is #159's (eng-onboarding); this card goes below where it will sit.
- **Sales report** shows stores as meters only (`sales/page.tsx`, "Per toko"); `SalesReport.stores` has orders, gross and net but not discounts (`sales.ts:40,148`). **Discount reasons** are stored (`order_discounts.reason`) and Counter shows them (`src/server/counter/orders.ts:1024`), but Studio's order detail shows only the name (`orders/[orderId]/page.tsx:133-137`) and `getStudioOrder` does not read the reason.
- **Stok** (`stock/page.tsx`) lists only stock-tracked items and has no sold-out switch. Availability lives in `store_dish_prices.is_available` per store and channel; Studio writes it in `saveDishStorePrices` (`src/server/menu/store-prices.ts:84-170`, permission `menu.availability`, audit row and Counter notice per change), Counter in `applyDishAvailability` (`src/server/counter/store-config.ts:145-195`, all of the store's channels at once). #185 (eng-resep) adds `StockTabs` to the same page header; this change adds a section below it, not in the header.
- **Invite.** `StoreAccessField` starts with "Semua toko" switched on for an owner (`src/components/admin/StoreAccessField.tsx:16`, `value={null}` from `staff/page.tsx:140`). The server already refuses an invite with neither "all stores" nor a store picked (`src/server/staff/staff.ts:281`, `checkStores`), so the silent default is in the UI only. `e2e/order-to-crm.spec.ts:158-163` invites without touching the field and must now pick "Semua cabang".
- **Per-store price** (`menu/[dishId]/page.tsx:582-690` `StorePrices`, action `menu/actions.ts:415-433`) shows one price and one "Tersedia" box per store per channel. `saveDishStorePrices` takes per-channel rows and stays as it is.
- **Roles.** `staff/roles/page.tsx:12-25` `MODULE_NAMES` has no `promotion` (the DB modules include it), so the group shows the code; `store` is "Toko".
- Existing tests: `tests/report-performance.test.ts`, `tests/studio-reports.test.ts`, `tests/store-prices.test.ts`, `tests/staff.test.ts` (database); none for the nav.
- Not here (other threads): store pages, `/qr`, `StoreCopyDialog`, `stores/labels.ts` (#160); the onboarding card and `/setup` (#159); "Shift kasir" (#175 adds its own nav item and will move into a group when it rebases).

## Principles that apply

`frontend.md` F1 (Studio is staff UI: the design README is the source; `ui-ux-pro-max` is not installed in this session), F2 (merchant colours from `--studio-*`/`--brand-*`, no new tokens), F3 (bottom bar and sheet: names, keyboard, Escape, focus, 48 px targets), F4 (motion tokens, reduced motion), F5 (390 px and desktop screenshots); `data-security.md` D1 (today's sales and the per-store table scoped by merchant and the viewer's stores; sold-out writes through the existing scoped service); `code.md` C1, C3 (reuse `saveDishStorePrices`, `ordersWhere`); `testing.md` T1, T3 (refused sold-out without permission), T5; `CONTENT_STANDARDS.md` and the design glossary for every label.

## Units

Two PRs from `main`, each under 1,000 lines. They touch different files apart from `studio.css`.

**PR A: navigation and Ringkasan** (`claude/prd-phase-1-pun4sw-ux-studio-nav`, Refs #188)

1. **Grouped navigation.** `src/lib/studio/nav.ts`: `studioNavGroups(base, can)` returns the five groups (Hari ini, Menu, Cabang, Uang, Lainnya) with only the items the permissions allow and no empty group; no "Mulai". `StudioNav` takes groups: a grouped sidebar from 960 px; under it the merchant card stays on top and a fixed bottom bar shows one button per group, which opens a sheet (`<dialog>`) with that group's items (a one-item group is a plain link). The current page's group is marked. Platform console keeps a flat list (one group without a heading). Sticky save bars move up by the bar's height on a phone. Test: `tests/studio-nav.test.ts` (groups by permission, order, labels, no Mulai, empty groups dropped).
2. **Reservasi and Tutup sementara.** `reservations/page.tsx`: one store opens its reservations page; several list the stores with a link each. Closures page title becomes "Tutup sementara".
3. **Penjualan hari ini.** `todaySales(db, scope, today)` in `src/server/reports/performance.ts` (orders and net sales counted as the report counts them). Ringkasan shows a small card linking to `sales?from=D&to=D`. Test: a case in `tests/report-performance.test.ts` (counts today only, excludes cancelled, respects the store scope).
4. **Labels.** Roles: `promotion` → "Promo", `store` → "Cabang". The sales-report labels ("Per dish" → "Per item menu", "Per toko" → "Per cabang", "Per channel" → "Per cara pesan") moved to PR B, which rewrites that page's tables (review of #204).

**PR B: reports, Stok, invite and store prices** (`claude/prd-phase-1-pun4sw-ux-studio-tables`, Closes #188)

5. **Per-store table.** `SalesReport.stores` gains discounts and average order; the report shows a table with stores side by side (orders, gross, discounts, net, average) when there is more than one store; on a phone the table scrolls inside its card. Test: `tests/studio-reports.test.ts` case.
6. **Discount reason.** `getStudioOrder` returns each discount's reason; the order detail shows it under the discount line, and the order list marks discounted orders. Test: `tests/studio-reports.test.ts` case.
7. **Stok sold-out switch.** `setDishSoldOut(db, actor, storeId, dishId, soldOut)` in `store-prices.ts` applies to all the store's enabled channels through `saveDishStorePrices` (same audit and Counter notice). The Stok page gets a "Habis hari ini" list of the store's items with one switch each, shown to staff with `menu.availability`. Test: `tests/store-prices.test.ts` (all channels change, prices kept, refused without permission or for another merchant's store).
8. **Invite scope.** `StoreAccessField` gets a `required` mode: two radio cards "Semua cabang" / "Cabang tertentu", none chosen, the form cannot be sent until one is. Editing an existing member keeps today's value. e2e invite picks "Semua cabang".
9. **One price per store.** `StorePrices` shows one price and one "Tersedia" per store, applied to all its channels; a store whose channels already differ, or "Atur per cara pesan", opens the per-channel rows. The action expands a store row to every channel. Test: `tests/store-price-form.test.ts` (pure: expand store row, keep per-channel rows, empty price = base).

## Definition of Done

- [ ] Studio shows five groups: Hari ini (Ringkasan, Pesanan, Reservasi, Tutup sementara), Menu, Cabang, Uang, Lainnya; a bottom bar at 390 px and a grouped sidebar on desktop; no "Mulai" item.
- [ ] Ringkasan has a "Penjualan hari ini" card that opens the sales report for today.
- [ ] Screen labels follow the design glossary on the screens this issue touches (no "dish", "promotion", "Penutupan", "Toko" in them).
- [ ] The sales report has a per-store table, and discounted orders show the discount's reason.
- [ ] Stok has a sold-out switch per item for the store, applied to all its channels.
- [ ] The invite form needs an explicit store scope; nothing is preselected.
- [ ] One price and availability change per store applies to all its channels.
- [ ] "promotion" shows as "Promo" in the permission list.
- [ ] Tests named in the units exist and fail without the change; every item checked at 390 px and desktop.

## Verification

`npm run check`; `npx vitest run tests/studio-nav.test.ts tests/report-performance.test.ts tests/studio-reports.test.ts tests/store-prices.test.ts tests/store-price-form.test.ts tests/staff.test.ts` with `TEST_DATABASE_URL`; Playwright screenshots of Ringkasan, the bottom bar and its sheet, sales, Stok, staff invite and the dish editor at 390 px and 1280 px.

## Rollout

No migration, no env var, no Coolify change. Roll back by reverting each PR.

## Plan review

- Coherence: units 1-4 and 5-9 cover each acceptance criterion; "Kasir & printer" from the design has no merchant-level page (devices live per store), so it is reached through Cabang as today.
- Feasibility: the bottom bar would cover the sticky save bars; unit 1 now offsets them. The Stok page header is changed by #185, so unit 7 adds a section instead of touching the header.
- Rules: unit 7 writes availability through `saveDishStorePrices`, which scopes by merchant and the viewer's stores and keeps the audit and Counter notice; no price changes. Unit 9 changes only how the form is filled; the server check is unchanged.
- Risk: no risky path (reports and menu services are not in CODEOWNERS' list; `src/server/staff` is not touched because the server already refuses an empty scope).

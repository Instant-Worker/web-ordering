# One brand name per merchant across both brand tables (#146)

## Problem

Two of a merchant's brands can end up with the same name when one staff member renames the main brand while another adds a brand. Guests choose between brands by name (`src/server/order/brand-choice.ts:62`), so the picker shows two identical choices.

## Research

- `src/server/brand/brand.ts` `refuseTakenName` is a check-then-act over `listBrands`. `saveBrand` locks only its own row (`lockBrand`, `FOR UPDATE` on `merchant_brand` or `brands`); `createBrand` locks nothing. The two writers share no lock. Claim holds; the new race test duplicates on `main`.
- `db/migrations/0040_brands.sql:39` `brands_merchant_name` covers `brands` only. `merchant_brand` has `merchant_id` as primary key: one row per merchant. **The issue's suggested index on `merchant_brand (merchant_id, lower(btrim(brand_name)))` would be unique by construction and would not stop the cross-table duplicate**, because the duplicate is between a `merchant_brand` row and a `brands` row.
- The main brand's shown name is `coalesce(merchant_brand.brand_name, merchants.name)` (`src/server/brand/read.ts:70`); its row is created empty on first use (`lockBrand`, every main-brand save).
- Existing tests: `tests/brands.test.ts` "adds a brand with a unique name…", "saves a second brand…".

## Principles that apply

`data-security.md` D1, D2 (forward-only, safe while the previous version serves), D9 (no rename of existing data); `testing.md` T2, T3, T4; ADR-049.

## Units

1. **Lock and trigger.** `lockBrandNames` (per-merchant advisory lock) at the start of `saveBrand` and `createBrand`. Migration `0061`: a trigger function on `brands` and `merchant_brand` that takes the same lock and raises `unique_violation` / `brand_name_taken` for a duplicate shown name; `isNameConflict` accepts it. Names are checked only when they change (service and trigger), so an existing duplicate locks nothing.
2. **Tests** (`tests/brands.test.ts`, "one name per brand across the main brand and the others (#146)"): five concurrent rename/create rounds leave one brand per name; direct SQL writes to either table are refused; an empty main-brand name compares as the merchant name; a pre-existing duplicate can still be saved and renamed away.

## Definition of Done

- [x] Concurrent `saveBrand` (main) and `createBrand` with the same name: exactly one succeeds, the other gets the field message.
- [x] The database refuses a duplicate written past the service.
- [x] Existing duplicates are not renamed and do not block other saves.
- [x] Tests fail on `main` and pass with the change.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/brands.test.ts`, then the full check. `npm run db:types` produces no change (triggers only).

## Rollout

Migration 0061 adds a function and two triggers; no table is rewritten. The previous version keeps working while it still serves: its writes pass through the triggers, which only refuse a duplicate it would also have refused sequentially. Local data checked for cross-table duplicates (none); production was not read. Roll back by reverting the PR but keeping `0061` (ADR-031).

## Plan review

- Coherence: units cover the race, the DB backstop and existing data.
- Feasibility: the trigger skips the empty main-brand row `lockBrand` inserts on every save, so a pre-existing duplicate of the merchant name does not block main-brand saves.
- Risk: data path (migration). Failure paths tested: race, direct writes, pre-existing duplicate.

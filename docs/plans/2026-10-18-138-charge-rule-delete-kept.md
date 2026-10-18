# Deleting a charge rule past orders used (#138)

## Problem

Studio's "Hapus" on a charge rule, and "ikut semua toko" on a store's version of one, hard-delete `charge_rules` rows. Once a placed order has been charged under the row, the delete fails on the `order_charges` foreign key and Studio shows a server error. Staff who manage charges notice: the rule cannot be removed at all.

## Research

- `src/server/charges/rules.ts` `deleteChargeRule` deletes every row of the code; `saveStoreChargeOverride(..., null)` deletes the store row.
- `db/migrations/0001_initial_schema.sql:763`: `charge_rule_id uuid REFERENCES charge_rules(id)`, no ON DELETE action. Both claims of the issue hold; reproduced with the new tests (23503 `order_charges_charge_rule_id_fkey`).
- Order history does not depend on the rule's current values: `order_charges` keeps its own snapshot (name, rate, amount; migration 0021 fills code/rounding).
- `src/server/pricing/order-pricing.ts:97` `selectChargeRules`: an inactive store row switches the charge off at that store. So `is_active` alone cannot mark "kept for history" (review of #274).
- `charge_rules_uq` (`0001:608`) is the `ON CONFLICT` target of store overrides and store copy; making it partial would break the previous app version during a rolling deploy (ADR-031).
- Existing tests: `tests/payments-charges.test.ts` "adds, orders, overrides per store and removes charge rules".

## Principles that apply

`data-security.md` D1, D2 (forward-only, safe while the previous version serves); `testing.md` T2, T3, T4; `code.md` (errors staff can act on); ADR-061.

## Units

1. **First version (reviewed, superseded).** Used rows switched off; a used store row on reset got a copy of the merchant rule's values. Hermes found the copy kept charging after the merchant rule was switched off.
2. **Archive (migration 0063, ADR-061).** `charge_rules.archived_at`; used rows are archived (off, code moved to `<code>~<id>`), unused rows deleted. Studio, pricing and store copy skip archived rows. A 23503 from a race with checkout becomes a `ChargeConfigError`. Tests in `tests/payments-charges.test.ts`: delete, reset, code reuse, follow-the-merchant after reset, per-store switch-off unchanged, and the race.

## Definition of Done

- [x] Deleting a rule an order used no longer errors; used rows stay in the database as archived history.
- [x] Unused rows are still deleted.
- [x] After a reset of a used store row the store follows the all-stores rule, later changes and switch-off included.
- [x] Switching a charge off at one store still works.
- [x] The code of a deleted rule can be used again.
- [x] The race with checkout gets a Studio message; tested.
- [x] Tests fail on `main` (23503) and pass with the change.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/payments-charges.test.ts`, then `npm run check`.

## Rollout

Migration 0063 is additive (one nullable column, one check that holds for every existing row). The previous version keeps working while it still serves: it does not read `archived_at`, and an archived row is inactive under a code no merchant rule has. Roll back by reverting the PR but keeping `0063` (ADR-031).

## Plan review

- Coherence: unit 2 covers both paths of the issue and every finding of the #274 review.
- Feasibility: the code rename keeps `charge_rules_uq` and every `ON CONFLICT` target as they are.
- Risk: money path (charges) and a migration. Failure paths tested: used/unused rows, reset, reuse, race.

# Deleting a charge rule past orders used (#138)

## Problem

Studio's "Hapus" on a charge rule, and "ikut semua toko" on a store's version of one, hard-delete `charge_rules` rows. Once a placed order has been charged under the row, the delete fails on the `order_charges` foreign key and Studio shows a server error. Staff who manage charges notice: the rule cannot be removed at all.

## Research

- `src/server/charges/rules.ts` `deleteChargeRule` deletes every row of the code; `saveStoreChargeOverride(..., null)` deletes the store row.
- `db/migrations/0001_initial_schema.sql:763` — `charge_rule_id uuid REFERENCES charge_rules(id)`, no ON DELETE action. Both claims of the issue hold; reproduced with the new tests (23503 `order_charges_charge_rule_id_fkey`).
- Order history does not depend on the rule's current values: `order_charges` keeps its own snapshot (name, rate, amount; migration 0021 trigger fills code/rounding).
- Precedent, PR #112 (`src/server/stores/duplicate.ts:515-560`): a store row a past order uses is kept and set to the merchant rule's values, or off when there is none.
- `charge_rules` has `is_active`; pricing skips inactive rules. No archive column, and no migration number is assigned to this issue, so the fix uses `is_active`.
- Existing tests: `tests/payments-charges.test.ts` "adds, orders, overrides per store and removes charge rules".

## Principles that apply

`data-security.md` D1 (merchant scope on every query), D2 (no migration needed); `testing.md` T2, T3; `code.md` (errors staff can act on); `CLAUDE.md` audit of settings changes.

## Units

1. **Keep used rows.** `deleteChargeRule` deletes the rows no order points at and switches off the ones that are (and the merchant row with them, so Studio still lists it); returns `{ kept }`. Reset of a used store row copies the merchant rule's values onto it instead of deleting; returns `{ kept }`. A 23503 from a race with checkout becomes a `ChargeConfigError`. Audit records `keptForOrders`. Tests: two new cases in `tests/payments-charges.test.ts`.
2. **Tell staff.** The charges actions return a `notice` when a row was kept; the delete form announces it.

## Definition of Done

- [x] Deleting a rule an order used no longer errors; the rule and its used store rows are off and stay in the database.
- [x] Unused rows are still deleted.
- [x] Reset of a used store row leaves the store charging what the merchant rule charges.
- [x] Studio says what happened.
- [x] Tests fail on `main` (23503) and pass with the change.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/payments-charges.test.ts`, then `npm run check`.

## Rollout

No migration or env var. Revert the PR to roll back.

## Plan review

- Coherence: units 1 and 2 cover the issue's two paths and its "map any remaining FK error".
- Feasibility: a kept store row with the merchant's values does not follow later merchant edits; the same trade-off #112 accepted, stated in the function comment and the notice.
- Risk: money path (charges). Failure paths tested: used/unused rows, store-only use, reset of used/unused rows.

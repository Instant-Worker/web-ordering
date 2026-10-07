# Copy a store's setup from another store (#101)

## Problem

ESB has "Duplicate From Other Branch": a new branch takes the whole setup of an existing one in one step. In Servana Studio every store after the first is set up by hand: hours, channels, settings, tax overrides, payment methods, store prices. Issue #101 asks for "Salin dari toko lain" on the Studio store page: pick a source store the staff member may manage, pick which groups to copy, see what will change, then copy in one transaction with an audit entry. Merchant staff opening a new outlet notice it.

## Research

Per-store configuration that exists today, and who edits it:

| Data | Table, where written | Permission |
| --- | --- | --- |
| Opening hours | `store_hours` (`0001_initial_schema.sql:186`), `saveStoreHours` in `src/server/stores/config.ts:478` (channel IS NULL rows only) | `store.write` |
| Closure dates | `store_closures` (`0001:195`), `addStoreClosure` `config.ts:520`, refuses past dates | `store.write` |
| Channels | `store_channels` (`0001:171`), `saveStoreChannel` `config.ts:443`, own channels `dine_in`/`takeaway` only | `store.write` |
| Order settings | `store_settings` overrides (`0001:129`), `saveStoreSettings` `config.ts:330` with `crossCheck`; `is_paused`/`paused_until` are live state set by `setStorePause` | `store.write` |
| Charges | `charge_rules` rows with `store_id` (`0001:590`), `saveStoreChargeOverride` `src/server/charges/rules.ts:268`; total rounding `merchant_rounding` store row, `saveTotalRounding` `rules.ts:325` | `charge.config` |
| Payment methods | `store_payment_methods` (`0001:577`), `saveStoreMethods` `src/server/payments/methods.ts:256`, which refuses a list that leaves a pay-per-order channel without an online method (`checkStoreCoverage`, `methods.ts:150`) | `payment.config` |
| Store prices | `store_dish_prices` (`0001:499`), `saveDishStorePrices` `src/server/menu/store-prices.ts:80`; `option_price_overrides` with `store_id` (`0001:509`, read by `src/server/order/menu.ts:380`, no Studio editor yet) | `menu.price`, `menu.availability` |
| Menu schedules, featured dishes | `menu_schedules`/`featured_dishes` with `store_id`, `saveSchedule`/`saveFeatured` in `src/server/menu/highlights.ts` | `menu.write` |

Claims in the issue checked:

- "Printer routes / receipt template" as a group: does not hold. `receipt_templates` is per merchant (`0016_receipt_templates.sql:4`), so every store already shares it. `print_routes` hang off `printers` (`0001:253`), and printers belong to a physical device and address. Both are left out; the dialog says so.
- `store_closures`: copying only dates from today on (store's own time zone, as `addStoreClosure` does) keeps the "no past closures" rule.
- Pause: live state, not setup. Copying it could stop a store taking orders, so it is never copied.
- Access: `accessibleStoreIds` (`src/server/stores/access.ts:11`) gives the stores a membership may manage; `lockStore` (`access.ts:35`) locks one. Studio actions check permissions with `hasPermission` (`src/server/auth/policy.ts`) in the action and pass the actor down (`src/app/admin/(app)/m/[merchant]/stores/actions.ts:48`).
- Audit: `audit()` in `src/server/menu/service.ts:77` writes `settings_audit_log` without `store_id`; `store-prices.ts:146` writes it with `store_id`. The copy writes one row per changed group with `store_id` = target.

Existing tests: `tests/store-config.test.ts`, `tests/payments-charges.test.ts`, `tests/store-prices.test.ts`, `tests/menu-highlights.test.ts` (database suites, two merchants, a store-limited membership).

## Principles that apply

`data-security.md` D1 (merchant and store scoping, two-merchant test), D3 (rupiah stay integers; rows copied as stored). `testing.md` T1, T3 (charges and payment methods are a risky path: failure paths, rollback), T5, T6. `code.md` C4 (thin action, logic in `src/server/stores/duplicate.ts`), C5 (reuse `lockStore` rules, `crossCheck`, coverage check). `frontend.md` F3 (dialog keyboard and focus, accessible names), F4 (motion tokens), F5 (screenshots at 390px and desktop). No migration, no ADR: it copies rows between existing tables under existing rules.

## Units

1. **Copy service** `src/server/stores/duplicate.ts`: seven groups (`hours`, `channels`, `settings`, `charges`, `payments`, `prices`, `menu`), each with a snapshot of one store, the target's next state from source and target (closures are merged, the rest replaced), a short Indonesian summary, a writer and its permission. `previewStoreCopy` returns before/after per group and a fingerprint; `copyStoreConfig` locks both stores in id order, checks access to both and the permission per group, refuses a stale fingerprint, writes changed groups only, checks settings with `crossCheck` and payment coverage on the result, and writes one audit row per changed group. Exports from `config.ts` (`writeStoreSettings`) and `methods.ts` (a store-level coverage check reused by `checkMerchantCoverage`). Test: `tests/store-duplicate.test.ts` (each group copied, excluded data untouched, cross-merchant source, store-limited staff, missing permission, idempotent rerun with no new audit rows, rollback when the payment check fails after hours were written, stale preview).
2. **Studio dialog**: `copyStorePreviewAction` and `copyStoreAction` in `stores/actions.ts` (parse, permission, call); a client `StoreCopyDialog` (native `<dialog>`, source list, group checkboxes with the missing permission named, preview cards, confirm) on the store page with a "Salin" anchor. Styles in `studio.css` with motion tokens.
3. **Manual test**: build, run on port 3115, drive with Playwright, screenshots in `/mnt/project-files/servana-gap/salin-toko/` and `manual-test.md`.

## Definition of Done

- [x] Store page has "Salin dari toko lain" for staff with `store.write`; only other stores of the same merchant the staff member manages are offered.
- [x] Groups: Jam buka & tanggal tutup; Channel & cara bayar; Pengaturan pesanan; Pajak, biaya & pembulatan; Metode bayar; Harga & ketersediaan menu; Jadwal & dish unggulan. A group whose permission is missing is shown disabled with the reason, and refused by the server.
- [x] Never copied: devices, printers and print routes, tables and QR, stock, integrations and keys, name/code/address/phone/location/time zone/cover, queue counters, past closures, pause.
- [x] Preview shows before → after per group and marks groups already equal; copy applies in one transaction, audits each changed row, and a rerun changes nothing.
- [x] Tests in unit 1 fail without the service.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/store-duplicate.test.ts`; `npm run lint && npm run typecheck && npm test && npm run build`; Playwright screenshots desktop and 390px of the dialog, the preview and the result.

## Rollout

No migration, env var or manual step. Roll back by reverting the PR; copied rows stay as ordinary store configuration and can be edited as before.

## Plan review

- Coherence: units 1–2 cover every acceptance item; unit 3 is the evidence.
- Feasibility: every group maps to a table with an existing writer and permission (table above). Printer routes and receipt templates dropped with reasons rather than built.
- Rules: money config (charges, payment methods) is copied row for row, never recomputed, so no float path; payment coverage is checked on the copied result as `saveStoreMethods` does, so a copy cannot leave a pay-per-order channel without an online method. Change from first draft: two concurrent copies in opposite directions could deadlock with `lockStore` on target then source, so both rows are locked in one query ordered by id.
- Built differently from the plan: the payment coverage check runs when the copy changes channels or payment methods (copied channels can also leave a paid-first channel without an online method), and only for groups that changed, so a rerun cannot fail. The manual test found that the store page's uncontrolled forms kept the pre-copy values; closing the dialog after a copy adds `?disalin=<time>` and the page keys the copied sections on it so they render again from the database.
- Copying a group replaces the target's rows with the source's. For order settings this means a setting only the target overrides goes back to the merchant's value; for charges, payment methods, store prices and menu schedules, a row only the target has is deleted. The preview names each of these rows ("… (dihapus dari toko ini)") with the value the store falls back to.
- Review of PR #112 (Hermes): the preview lists every differing row with its values (prices per dish and channel, option prices, availability; charges with base, channels, rounding, order and tax-exempt categories; payment methods with sources), never a bare count; settings are checked with `crossCheck` in the preview and the confirm is disabled while a problem stands; menu or price rows that point at another merchant's menu are refused instead of skipped; the copy needs the preview's fingerprint; only the copied sections of the store page render again after a copy.
- Second review of PR #112 (Hermes): a store's own charge rule can be pointed at by `order_charges.charge_rule_id` (no cascade), so the copy never deletes such a rule. Rules of a code the source has are updated in place by `(merchant_id, code, store_id)`, keeping their id. A rule only the target has is deleted when no order points at it; otherwise it is kept and set to what the source charges: the merchant rule's values, or off when the merchant has no rule of that code. The preview says "tetap tersimpan karena sudah dipakai pesanan". A database constraint that still fails (another table pointing at a copied row, a row added meanwhile) is reported with the group's name, never as a raw error. The audit log gets one row per row the copy added, changed or removed, with its real table and key. The menu preview shows the merchant's featured list a store follows. `?disalin=` keeps a revision per copied group, so a second copy does not reset sections an earlier copy wrote.
- Approving review of PR #112 (Hermes), two minors: a group now counts as changed exactly when a row it writes differs, by the same comparison that produces its audit rows, so names shown only in the preview never mark a group changed without an audit row; payment rows are read with left joins, and a row whose method does not resolve to this merchant is refused instead of dropping out of the preview.
- Follow-up outside #101: `deleteChargeRule` and `saveStoreChargeOverride(…, null)` in `src/server/charges/rules.ts` delete rules the same way and fail with the same foreign key once an order used the rule.
- Risk: touches `src/server/payments` and reads `src/server/charges` rules; failure paths (refused coverage rolls back the whole copy, stale preview, missing permission) are tested. Owner sign-off needed on the payments change.

# Reset production and reseed it with Nostro's ESB menu (#95)

## Problem

The owner asked to empty production and recreate it with a platform admin, a Nostro brand login, one login per store (Tebet, Cafe Indy Bintaro, RSPI) and the menu exactly as Nostro's ESB web ordering shows it, photos included. Coolify scheduled-task commands are capped at 255 characters, so the job and its data have to ship in the app image.

## Research

- The menu was captured from https://esborder.qs.esb.co.id/NSTRO on 2026-10-06 (`qsv1/menu`, one response per store and order type). Menus and prices match across order types within a store; 58 dishes differ in price between stores; no dish has extras or packages, so there are no customization groups. 43 dishes have a photo.
- `seedMerchant` (`src/server/onboarding/service.ts`) creates a merchant with sign-up defaults; the job reuses it so roles and settings match a real sign-up.
- Store logins: `membership_stores` limits a membership to stores (`src/server/stores/access.ts`); "Manajer toko" is a starter role (`src/server/staff/roles.ts`).
- Reference rows from migrations live in `channels`, `payment_methods`, `integration_providers`, `permissions` (`0002_reference_data.sql` and later); they must survive the reset.
- The runner image holds only the standalone server and migrations (`Dockerfile`); `pg`, `kysely` and `aws4fetch` are in its `node_modules`.

## Principles that apply

`data-security.md` (no secrets in the repo: the password comes from env), `testing.md` (a PostgreSQL suite proves the result), `CLAUDE.md` (money as integer rupiah; `nostro` only in seed data).

## Units

1. **Seed data**: `db/seeds/nostro-esb.json`, one dish per line.
2. **Job**: `src/server/seed/esb-menu.ts` (check, dump, reset and seed, copy photos) and `scripts/esb-menu-reset.mts`. The script backs up every table to object storage in one repeatable-read snapshot (`bytea` kept as hex), reads it back and checks every table and row count before deleting anything, and the wipe refuses a table the backup does not hold; it refuses to run without `ESB_RESET_CONFIRM=reset-servana` and `ESB_RESET_PASSWORD`. Test: `tests/esb-menu-seed.test.ts`.
3. **Image**: `npm run jobs:build` bundles the script with esbuild to `jobs/esb-menu-reset.mjs`; the Dockerfile copies it into the runner.

## Definition of Done

- [ ] The seed check rejects fractional prices, unknown stores and dangling category entries.
- [ ] After the reset only Nostro exists, reference rows are unchanged, the five logins work with the given password and each store login is limited to its store.
- [ ] Each store sells only its own ESB dishes at its own prices; a dish ESB shows sold out at a store is unavailable there.
- [ ] Photos and store banners are copied to storage; a failed photo is reported.

## Verification

`npm run typecheck`, `npx eslint`, `TEST_DATABASE_URL=… npx vitest run tests/esb-menu-seed.test.ts`, `npm run build && npm run jobs:build`, and a local run of the bundled job from the standalone output.

## Rollout

After merge and deploy, a temporary Coolify scheduled task on the app runs
`cd /app && ESB_RESET_CONFIRM=reset-servana ESB_RESET_PASSWORD=… node jobs/esb-menu-reset.mjs` once and is then deleted. Rollback: the pg_dump files Coolify took on 2026-10-06 15:48–15:52 UTC and the JSON backup the job writes to `backups/` in object storage.

## Plan review

Checked that the wipe keeps the migrations' reference rows (test), that a missing backup stops the job before any delete, and that the password never enters the repo.

## Review follow-up (2026-10-06)

Hermes' review of #96 found that ESB's sold-out flags were dropped (26 of 28 pairs sat at the base price and got no row), that `bytea` did not survive the JSON backup, and that the dump and the wipe listed tables separately with no snapshot. All three are fixed and pinned in `tests/esb-menu-seed.test.ts`.

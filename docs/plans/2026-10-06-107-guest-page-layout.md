# Guest page layout: welcome page or straight to menu, and a Back URL (#107)

## Problem

ESB's "Page layout" lets a merchant decide whether guests land on a welcome page or go straight to the menu, and set a Back URL shown as a back button. Servana has neither. The issue asks Studio to offer both per store (or channel), Servana Order to follow the choice while table QR links keep going straight to the table's menu, and the Back URL to be https only and checked on the server. Merchants who send guests from their own website notice: guests get a way back, and a store can open on a branded welcome screen.

## Research

- There is no welcome page today. `src/app/order/[tenantSlug]/route.ts:11` reads the link, keeps it in the `servana_entry` cookie and always redirects to `/menu`. `menu/page.tsx:8` sends the plain merchant link at a merchant with several stores to the store picker (`stores/page.tsx`, PR #94). So today's "landing" is the menu header (`BrandHeader.tsx` `MenuHeader`: cover, logo, tagline, greeting), or the store picker for a brand link with several stores. The default must keep exactly this.
- `resolveEntry` (`src/server/order/menu.ts:136`) decides the store for each link kind: `table`, `store` (takeaway link), `chosen` (`?store=<code>`, which is both a store's own link and the picker's choice, `StorePicker.tsx:68`), `none`. `loadOrderPage` sets `needsStoreChoice` (`menu.ts:563`).
- Ordering settings are one list in `src/server/settings/fields.ts`: each key is a `merchant_settings` column with a nullable `store_settings` override, parsed server-side by `parseSetting` in the Studio actions (`stores/actions.ts:215-228`) and rendered by `SettingsForm` on both the merchant settings page and the store page (`stores/[storeId]/page.tsx`, `#pengaturan`). Adding two fields there gives a merchant default and a per-store override with no edit to the store page, which #112 and #116 also change.
- `effective_store_settings` (`0008_store_config.sql:5`) is a view; extending it with `CREATE OR REPLACE VIEW` would collide with any parallel migration (0026-0032) that also appends columns. The new values are read with an explicit coalesce instead.
- Per channel: in Servana the guest picks dine in or takeaway on the menu, so the first screen is shown before a channel is known, except on the takeaway link. A per-channel setting would give the plain store link two answers. The setting is per store (with a merchant default) and covers every link that opens a store; table QR is fixed to the menu.
- Tests in the area: `tests/store-config.test.ts` (setting fields, store settings in PostgreSQL), `tests/order-menu.test.ts` (entry parsing, `loadOrderPage` against PostgreSQL), `tests/order-entry.test.ts` (route handler).

## Principles that apply

`code.md` C1, C4, C5; `data-security.md` D1 (scope by merchant and store, two-merchant test), D2 (additive migration 0030); `testing.md` T1, T3 (bad URLs rejected), T5; `frontend.md` F2-F5 (brand variables, accessible back link, motion tokens, 390px screenshots); `docs/CONTENT_STANDARDS.md` for the guest copy.

## Units

1. **Settings and migration**: `db/migrations/0030_guest_page_layout.sql` adds `guest_landing` (`menu` default, or `welcome`) and `back_url` (https, at most 300 characters, checked by constraint) to `merchant_settings` and nullable to `store_settings`. `fields.ts` gains a `url` kind (https only, no credentials, a host, max length) and a "Halaman tamu" group with both fields. Tests in `tests/store-config.test.ts`.
2. **Routing decision**: `src/server/order/landing.ts` with a pure `pickLanding` (table QR and a store just picked go to the menu; otherwise `welcome` opens the welcome page) and `loadGuestLayout` reading the effective values scoped by merchant and store. `route.ts` redirects to `/welcome` when the decision says so; the picker marks its links `via=picker`. `loadOrderPage` passes `backUrl` and `landing` to the guest pages. Tests in `tests/order-landing.test.ts` (pure and PostgreSQL with two merchants).
3. **Guest UI**: `/order/<merchant>/welcome` (brand cover, logo, name, tagline, greeting, store and open state, "Lihat menu" or "Pilih toko", brand links). A "Kembali ke <host>" link in the menu header, the picker and the welcome page when a Back URL is set; same tab. Copy in ID and EN.

## Definition of Done

- [ ] Studio merchant settings and store settings offer "Halaman sambutan dulu" or "Langsung ke menu", and a Back URL; http, `javascript:` and over-long URLs are refused by the server.
- [ ] With "Langsung ke menu" (the default) every link behaves as today.
- [ ] With "Halaman sambutan dulu" the merchant and store links open the welcome page; table QR and a store picked in the picker open the menu.
- [ ] A set Back URL shows as an accessible link "Kembali ke <host>" in the guest header, opening in the same tab.
- [ ] Settings reads are scoped by merchant and store, proven with two merchants.

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`, `npm run build`; Playwright screenshots at 390px of the menu with a back link, the welcome page, and Studio settings at desktop and 390px in `/mnt/project-files/servana-gap/tata-letak-tamu/`.

## Rollout

Migration 0030 is additive with defaults that keep today's behaviour; the previous app version ignores the new columns. No env vars. Roll back by reverting the PR; the columns stay unused.

## Plan review

- Coherence: units 1-3 cover each acceptance line; the default `menu` with no Back URL keeps every link unchanged.
- Feasibility: settings fields render on both Studio pages through `SettingsForm`, so the store page itself is not edited (keeps clear of #112, #116). The menu header gets one small link (#115 touches `MenuExperience`, not `BrandHeader`).
- Rules: no money, payment or ESB path touched. The Back URL is validated at the action boundary and by a database constraint; it is re-checked when read before it reaches the page.
- Finding applied: a store override cannot clear a merchant's Back URL (null means "follow the merchant"). Accepted for now; a store can set its own URL. Noted as a follow-up.

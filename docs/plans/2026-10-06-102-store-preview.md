# Live phone preview on the Studio store page (#102)

## Problem

ESB shows a phone preview beside its Company and Banner pages. Servana Studio has one on the Brand page and in CRM templates, but the store page, where staff switch channels, pay modes, the e-menu and the store name, shows nothing of what guests will see. Staff only find out after saving and opening Servana Order on a phone. Done means: the store page shows the guest screen beside the forms and it changes as fields change, before saving; on a phone the same preview opens from a "Lihat preview" button.

## Research

- The store page is one server component: `src/app/admin/(app)/m/[merchant]/stores/[storeId]/page.tsx`. Its forms are uncontrolled `ActionForm`s: one per channel (`ChannelCard`, fields `isEnabled`, `dineInMode`, `paymentTiming`, `minOrderAmount`), the store settings (`SettingsForm`, fields `mode:<key>` plus `<key>`, inherited rows render no input), and the details form (`name`, `code`, `isActive`). The page already computes the open/paused/closed state (`state`, around line 190).
- Brand page preview: `src/components/admin/BrandForm.tsx:280` draws its own phone with `.studio-phone*` classes (`src/app/admin/studio.css:2283`) and a made-up dish. CRM: `crm/_ui/TemplateEditor.tsx:79` previews a message, not a screen. Neither renders guest components, so both can drift from Order.
- What guests see comes from `loadOrderPage` (`src/server/order/menu.ts:476`): `resolveEntry` (`menu.ts:136`) picks the channels for the link (table QR means dine in; takeaway link means takeaway; the plain link offers counter dine in and takeaway), `ordering` turns into `view_only` without channels, and `guestPayment` maps `pay_at_counter` to counter, `open_bill` to bill only from a table QR, otherwise online. `orderingBlock` (`src/lib/ordering/availability.ts`) ranks the e-menu over closed or paused.
- Guest components read everything from `useOrder()` (`src/components/ordering/OrderProvider.tsx`), whose provider also writes telemetry and storage, so it cannot run in Studio. `MenuHeader`, `StoreNotice`, `LanguageToggle` and `ServiceModeChip` only read the context.
- The checkout pay-mode heading and the counter/bill card are inline in `ServerCheckout` (`src/components/ordering/CheckoutExperience.tsx:202`).
- Guest CSS (`src/app/globals.css`) is loaded in the root layout, so guest classes render in Studio when the `--tenant-*` and `--brand-*` variables are set on a wrapper.
- Order does not yet honour `require_name`, `require_phone` or `allow_item_notes` in its screens (checkout fields are always optional; the dish sheet always shows the note), so the preview does not show them either. Minimum order is only shown to guests as the `below_minimum` error.
- PR #112 adds "Salin dari toko lain" to the same page and wraps the channel to settings sections in a keyed fragment.
- Tests: `tests/store-config.test.ts`, `tests/order-entry.test.ts` and `tests/ordering-availability.test.ts` cover the server rules; no test covers Studio forms. Vitest runs in node, with no DOM library.

## Principles that apply

- `frontend.md` F2 (brand from `--brand-*`), F3 (accessible names, keyboard, focus), F4 (motion tokens, reduced motion), F5 (phone screenshots), F6 (no invented dishes or prices: the preview shows placeholder rows, not made-up dishes).
- `code.md` reuse before writing (guest components rendered through a read-only context instead of a copy).
- `testing.md` T1 (mapping tests fail when a rule breaks), T5 (Nostro-shaped data), T6 (the database test for the brand look runs for real).
- `data-security.md`: the brand look query scopes by `merchant_id`; nothing secret reaches the browser.

## Units

1. **Draft-to-preview mapping** (`src/lib/stores/guest-preview.ts`, `tests/store-guest-preview.test.ts`): reads the channel, settings and details forms into a `StoreDraft` and turns it with the chosen link, status and service mode into the guest model (channels on that link, ordering block, pay mode, minimum order), following `resolveEntry`, `loadOrderPage` and `orderingBlock`. Test first: each setting changes the model.
2. **Shared guest pieces** (`OrderProvider.tsx`, `OrderControls.tsx` untouched, `CheckoutExperience.tsx`): a `OrderPreviewProvider` that serves a read-only context with no telemetry or storage, and a `PaymentIntro` component used by both `ServerCheckout` and the preview.
3. **Brand look for the preview** (`src/server/brand/guest-look.ts`, database test): the same `--tenant-*` and `--brand-*` values `loadOrderPage` gives guests, scoped by merchant. The test compares it with `loadOrderPage` for the seeded merchant and checks a second merchant.
4. **Preview UI** (`src/components/admin/StorePreview.tsx`, `studio.css`, page): a client wrapper around the page that reads the forms on every input and renders the phone; sticky column on desktop, a sheet with focus trap and Escape on phones. Component test renders the phone with `react-dom/server` for a few models.
5. **Manual test** with screenshots at desktop and 390px.

## Definition of Done

- [x] The store page shows a phone preview of the Order menu and checkout, in the merchant's brand (colours, logo, font, name).
- [x] Editing the store name, a channel switch, dine-in mode, pay mode, minimum order, the e-menu setting or "Toko aktif" changes the preview before saving.
- [x] Open, paused and closed can be previewed with Order's own guest message.
- [x] Desktop: sticky column on the right. Phone: "Lihat preview" opens a sheet that traps focus, closes on Escape and returns focus; motion uses tokens and stops with reduced motion.
- [x] Mapping and component tests exist and fail when a rule breaks (checked by breaking the store-link rule in `guest-preview.ts` and the stored-brand branch in `guest-look.ts`).

## Departures from the plan

- `savedDraft` joined unit 1 so the page builds the starting draft in one call.
- The page's rise-in animation sat on each section; with the layout as the only child it left a transform that pinned the phone sheet to the page. The sections now animate inside the layout (`studio.css`).
- Studio's `.admin h1/h2` sizes reached the guest headings; the phone restates Order's sizes.
- The preview styles sit before the store-page block of `studio.css`, not at the end, so they merge cleanly with #112 (checked with `git merge-tree`).

## Verification

`npm run lint && npm run typecheck && npm test` with `TEST_DATABASE_URL`, `npm run build`, then Playwright on the built app: desktop and 390px screenshots before and after editing fields, in `/mnt/project-files/servana-gap/preview-toko/`.

## Rollout

No migration, no env var, no ADR. Revert the PR to roll back.

## Plan review

- Coherence: units 1, 2 and 4 cover every field the issue lists; unit 3 gives the brand. Status cannot be a draft (the pause form acts at once), so the preview offers a status switch that starts on the store's real state.
- Feasibility: the page stays a server component; the change there is one wrapper element at the top and bottom, so it merges with #112.
- Rules: no money or order path changes; `ServerCheckout` only moves markup into `PaymentIntro`.
- Risk: no risky path is modified. `guest-look.ts` reads `readTheme` from `src/server/order/menu.ts` without changing it; the database test guards against drift.

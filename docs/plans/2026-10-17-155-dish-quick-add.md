# Add a dish from a phone in under a minute, with a live guest preview (#155)

## Problem

PRD U3 and U7 (Phase 1). A one-outlet owner adds dishes from a phone. Today adding a complete dish takes several stops: the menu page form (name, price, category), then the dish editor for the photo, then one customization group at a time. The guest preview exists only on the store page. The issue asks for a quick-add flow on a 390 px screen (photo, name, price, category, reusable customization groups picked from a list, one save) and a live preview of the dish as the guest sees it in Servana Order, with the merchant's brand, in the dish editor and while editing its customization groups. Owners and staff notice it in Studio's menu pages.

## Research

- The add form on the menu page is a collapsed `<details>` with name, base price and category checkboxes, posting `createDishAction`, which redirects to the editor (`src/app/admin/(app)/m/[merchant]/menu/page.tsx:126-176`, `menu/actions.ts:176-185`). No photo and no groups. `e2e/live/fresh-server.spec.ts:77-82` drives that form.
- The editor saves info, photos and each group with separate forms (`menu/[dishId]/page.tsx:774-905`). Photo upload is `uploadDishPhoto` (`src/server/menu/photos.ts:51`): process with sharp, put to storage, insert the row in a transaction, remove the file if the row is refused.
- **Premise check, "reusable customization groups":** groups belong to one dish (`customization_groups.parent_dish_id`, `src/server/menu/service.ts:747-771`); what is shared between dishes is the option's child dish (`customization_options.child_dish_id`). There is no group library. So "pick a reusable group" here means copying an existing group of another dish (name, English name, rule, options with the same child dishes, price, default and max qty, and per-store option prices) onto the new dish. No migration. A linked shared group would need a schema change and is out of scope.
- The store page preview (`src/components/admin/StorePreview.tsx`) renders real guest components inside `OrderPreviewProvider` (`src/components/ordering/OrderProvider.tsx:373`), with `--tenant-*`/`--brand-*` vars from `getGuestLook` (`src/server/brand/guest-look.ts:20`). It reads the page's forms on input/change/click once per frame and shows the phone as a sticky column on desktop or a sheet on a phone. That shell is reusable; the store-specific parts are the draft and controls.
- The guest dish sheet is `ItemSheet` (`src/components/ordering/ItemSheet.tsx`), a modal: it locks body scroll, takes focus, closes on Escape, renders a backdrop. The list row is `DishRow`, private to `MenuExperience.tsx:325`. The guest `MenuItem` is built in `src/server/order/menu.ts:502-570` (option name = child dish name, empty `helperText`, image from the primary photo).
- `PreviewArtwork` uses `next/image`, which cannot optimise a `blob:` URL (the photo picked before upload).
- `parseRupiah` accepts "25000", "25.000" and "Rp 25.000" (`src/server/menu/validation.ts:21`).
- Existing tests: `tests/menu-service.test.ts` (database), `tests/dish-photos.test.ts`, `tests/store-guest-preview.test.ts` (pure form-reading), `tests/selection-rule.test.ts`.
- `ui-ux-pro-max` is not installed in this session; the UI follows `docs/principles/frontend.md`, `docs/MOTION.md`, the Studio patterns in `src/app/admin/studio.css` and the frontend-design skill.

## Principles that apply

`data-security.md` D1 (every query scoped by `merchant_id`; a group of another merchant cannot be copied, tested with two merchants); `code.md` C1, C3, C5 (reuse the preview shell, `insertDish`, photo storage helpers); `testing.md` T1, T5, T6; `frontend.md` F2 (brand from `getGuestLook`), F3 (labels, keyboard, focus, the preview sheet traps focus), F4 (motion tokens, reduced motion), F5 (screenshots), F6 (preview shows only what staff typed; no invented dish).

## Units

1. **Server: quick add.** `src/server/menu/quick-add.ts`: `listReusableGroups` (groups of active menu dishes, de-duplicated by name, rule and options, with how many dishes use them) and `quickAddDish` (one transaction: insert dish and categories via a shared `insertDish`, copy picked groups with options and option store prices, insert the photo row). The photo is processed and put to storage before the transaction under a pre-generated dish id, and removed if the transaction fails, so a refusal leaves nothing behind. `photos.ts` splits `uploadDishPhoto` into `putDishPhoto`/`insertDishPhotoRow`/`removeDishPhoto` without changing its behaviour. Test: `tests/menu-quick-add.test.ts` (database: copy, de-dupe, two merchants, refused group rolls back).
2. **Guest preview model.** `src/lib/menu/dish-preview.ts`: build a guest `MenuItem` from a Studio dish draft, and read the dish editor's forms (info, group rule, option price, new-group rows) into the draft. Test: `tests/dish-preview.test.ts`.
3. **Shared guest components.** `ItemSheet` gets an `inline` mode (no backdrop, no focus/scroll lock, not a dialog, add does nothing). `DishRow` is exported. `PreviewArtwork` skips optimisation for `blob:` URLs. The store preview shell moves to `src/components/admin/PreviewShell.tsx` and both previews use it.
4. **Studio UI.** `menu/new` quick-add page (camera photo, name, formatted price, category chips, group picker, "Simpan" and "Simpan & atur detail"), linked as the main "Tambah dish" button; the dish editor gets the live preview (list row / opened sheet, ID/EN). `quickAddDishAction` validates as the other actions do. Live e2e spec updated.

## Definition of Done

- [ ] At 390 px a dish with photo, name, price, category and picked groups is saved with one tap; description, English, codes, store prices stay in the full editor.
- [ ] Price is integer rupiah, shown formatted while typing; the server parses and checks `menu.price`.
- [ ] Picked groups appear on the new dish with the same options and rules; a group of another merchant is refused.
- [ ] The dish editor shows the dish in the real guest row and sheet with the merchant's brand, following unsaved edits to info, group rule and option price.
- [ ] Labels, keyboard, visible focus; the preview sheet traps focus and closes on Escape; reduced motion respected.
- [ ] A scripted add-dish flow at 390 px finishes well under a minute (timed with Playwright).
- [ ] Tests above exist and fail without the change.

## Verification

`TEST_DATABASE_URL=… npx vitest run tests/menu-quick-add.test.ts tests/dish-preview.test.ts`; `flock … npm run check`. Playwright script at 390x844 and 1440x900 against `next dev` on port 3303: timed quick add, editor preview, keyboard pass. Screenshots in `/mnt/project-files/servana-prd/fase-1/dish-hp/`.

## Rollout

No migration, env var or Coolify change. Photo upload needs the storage env vars already used by the editor; without them the quick-add page hides the photo field. Roll back by reverting the PR.

## Plan review

- Coherence: units 1-4 cover each acceptance criterion; "under a minute in the persona test" can only be approximated with a scripted timing, said so in the PR.
- Feasibility: copying groups fits the schema (Research); the cycle/depth trigger still runs on the copied options and `friendlyDbError` maps it.
- Rules: no money, payment or ESB path. Copied options keep their child dish, so the flattened ESB menu (ADR-007) sees the same codes. Prices stay integer rupiah.
- Risk: no CODEOWNERS path. Change from the first draft: store the photo before the transaction instead of after it, so a failed save never leaves a dish without the photo the owner picked.

## Step 2: shared choice groups (ADR-056, migration 0046)

The lead asked for groups that are reused, not copied: one edit changes every item. Personas (Sari, a chain) could not tell that a copied "Saus" stayed separate.

- **Research correction.** The plan review above said copied options keep their ESB codes. They do not: `external_mappings` holds a code per option row (`entity_type = 'customization_option'`, `src/server/pos/jobs.ts` `loadPosMappings`), so a copy has none and the next menu push stops with `PosMappingError` (`src/server/pos/flatten.ts`). Step 2 copies the source option's mapping rows with the option.
- **Model.** Nullable `customization_groups.shared_group_id`; copies with the same id are kept the same by `src/server/menu/service.ts` (group edit, option add, update, remove, move, matched by `child_dish_id`). Read paths unchanged. Rejected a group library table: it changes the guest menu, pricing, Counter sync and the flattening for no visible difference (ADR-056).
- **UI.** The editor names the other items ("Grup ini juga dipakai di …. Ubah sekali, semua ikut."), offers "Lepas dari grup bersama", and deleting a shared group says "Hapus dari item ini". The picker says a picked group is shared.
- **Tests.** `tests/menu-shared-groups.test.ts`: propagation of every edit, leaving, deleting from one item, merchant isolation with a forged shared id, and the ESB path (copied codes flatten identically, a rule edit reaches every flattened item, a new unmapped option on a shared group stops the push naming both copies).
- **Not synced.** Per-store option prices (`option_price_overrides`) stay per option row; the editor says so.

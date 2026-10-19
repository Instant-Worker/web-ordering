# Hide the Studio settings nothing reads; Counter banner on a closure date (#368)

Written after the fact for #388, which spanned Studio and Counter without a plan (Hermes's review of #388, finding 1). It records what was decided so the next person can bring the settings back.

## Problem

The PM's review found Studio settings that change nothing: "Pesanan masuk: Kasir menerima dulu" with its time limit (`accept_mode`, `accept_timeout_min`), "Tamu boleh membatalkan sebelum pesanan diterima" (`customer_can_cancel`) and "Kirim struk digital lewat" (`receipt_channel`). An owner who switches them expects a change that never happens. Separately, a closure date must stop only guest orders. Counter keeps selling, and the till says the day is marked closed.

## Research

- A grep over `src/`, `db/` and `scripts/` finds no reader of the four settings outside `src/server/settings/fields.ts` and the generated `db/types.ts`. The columns live in `db/migrations/0001` and `0008` (`effective_store_settings`).
- `crossCheck` refused turning "Wajib isi nomor HP" off while the stored receipt channel was WhatsApp, with a message about a setting the owner could no longer see.
- Counter's sale path never read `store_closures`. Only the guest's `storeOrderingState` did, by the store's local date (`localClock(now, timeZone).date`).

## Decision: hide, not implement, not delete

- Implementing acceptance, guest cancellation and digital receipts is product work of its own. Until then the switches mislead.
- Deleting the columns, or a migration that rewrites stored values, would lose what merchants chose (DEFAULTS RULE). So each field is marked `hidden: true`. The forms neither show nor read hidden fields (`SHOWN_FIELDS`, `SHOWN_STORE_FIELDS`, `readSettingsForm`), so a save never writes them, and the stored values stay.
- The receipt rules in `crossCheck` are skipped while `receipt_channel` is hidden. ADR-018 records that they come back with the setting.
- To bring a setting back: remove `hidden` in the same PR that makes the code read it. For `receipt_channel`, restore its `crossCheck` arm as well.

## Units (as shipped in #388)

1. `fields.ts` `hidden` flag, the shown-field lists, `readSettingsForm`, the gated receipt rules. `SettingsForm.tsx` drops empty groups. Store-copy preview rows skip hidden keys, but the values are still copied. Tests: `tests/settings-hidden-dom.test.ts`, `tests/store-config.test.ts`, `tests/store-duplicate.test.ts`.
2. `isClosedToday` in `availability.ts` (the same date expression as the guest page), `closedToday` in the live part of the Counter snapshot, and `ClosedTodayBanner` ("Hari ini cabang ditandai tutup."). Selling is unchanged. Tests: `tests/counter-closed-today-dom.test.ts`, `tests/counter-api.test.ts`.

## Definition of Done

- [x] The four settings are hidden, a save leaves their stored values alone, and no migration runs.
- [x] Counter sells on a closure date and shows the banner.

## Rollout

No migration. Roll back by reverting #388.

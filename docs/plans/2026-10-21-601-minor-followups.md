# Minor findings from #592, #593, #600, #604 and #607 (#601)

## Problem

Issue #601 collects the minor findings that QA, Hermes and PM CRM left on five merged PRs. None blocked a merge. Each is a wrong sentence, a check that sits only on the screen, or a rule that refuses the wrong thing. The owner asked for each to be fixed where it starts, with the paths next to it checked too. QA sees the result on Studio's Kirim pesan, promo and report screens, on Counter's Pelanggan panel and shift close, and in the struk link check.

## Research

Items already fixed on main before this PR (checked, nothing to do):
- #592 minor 1, struk rule tied to an object identity: `styleTextError` takes the kind from the style key (`src/lib/crm/style-text.ts:171-178`, `src/server/crm/styles.ts:406`).
- #592 nit, struk text replaced without telling the owner: the editor shows "Teks ini tidak dikirim karena berisi promo atau link." (`StyleTextEditor.tsx`, `savedRefused`).
- #593 R1 and R2, #602 and the double space shipped in #604.

Open items, each traced to where it starts:

| # | Item | Where it starts |
|---|---|---|
| 1 | No sign of a waiting draft outside the open text (QA on #600) | `StyleTextEditor.tsx`: `conflicts` is only read for the open slot |
| 2 | An old-format draft with the saved words still asks | the replay effect compares versions, never words |
| 3 | "Berhenti terima promo" underlined in a test email | `email-html.ts:229`: the sample `<span>` carries `text-decoration:underline` |
| 4 | Email conflict box has no subject | the conflict box renders only `conflict.body` |
| 5 | A retry with the same nonce counts twice | `consumeRate` counts every call; the nonce never reaches it |
| 6 | A provider refusal still costs a test (Hermes nit on #600) | `spend()` runs before `sender.send` and is never given back |
| 7 | `emptyWithoutVoucher` refuses "🎉🎉🎉" on a non-promo text | `fill-message.ts:45` tests for letters, whatever the variables; the enqueue fallback (`messaging.ts:475`) swaps such a text for the default too |
| 8 | Raw `*••••••*` in the suggestion sheet | `ReadySuggestions.tsx:196` renders each piece with `WhatsAppText`; QuickPromo had its own inline `whatsAppSegments` loop |
| 9 | SPACED_DOMAIN refuses "cc bagian keuangan", "tk pertiwi", "com kami" | `style-text.ts:92`: any word after the ending |
| 10 | "kopi.xn--p1ai", "bit." + line break + "ly", "kopi . id" pass | no punycode rule; `[ \t]+` after the dot; "id" not in the spaced list |
| 11 | A cancelled or expired unpaid order answers `not_paid` | `receipts/state.ts:35`: the paid check comes before the closed checks |
| 12 | Ledger "earn" says "Dapat dari pesanan" on a stamp card | `LEDGER_LABELS` is mode-blind; the customer page alone used `words.earn` |
| 13 | `?sort=tier` accepted on a stamp card | `parseMemberFilters` knows no mode; the same goes for `?tier=` and `?filter=top_level`, and for `?tier=` on Daftar pelanggan |
| 14 | The server makes a promo nobody gets before it ends | `promoNoneBeforeEnd` lives in the UI layer; `createQuickPromo` (one-screen promo, Kirim lagi, suggestion sheet) never asks it |
| 15 | "Hapus dulu untuk ganti voucher" with no Hapus (QA N1 on #607) | `MemberPanel.tsx:520` and `secondVoucherRefusal` ignore `removable` |
| 16 | A shift close with a print error shows as a red toast (QA N2) | `ShiftScreen.tsx:324` picks one tone for both |
| 17 | ADR-035 still states the old hold rule | `docs/DECISIONS.md:241` |
| 18 | A stamp-mode reward tap says "Poin kurang" (Hermes nit on #607) | `redeemMemberReward` reads points before the mode |

Not done: the memberView poll-cost nit on #607 is optional ("when the poll budget is reviewed") and changes no behaviour.

## Principles that apply

`code.md` (one rule in one place), `testing.md` (table-driven guards that fail without the change, reverse cases), `frontend.md` (accessible names on the new marks), `CONTENT_STANDARDS.md` for the new sentences.

## Units

1. **Studio texts**: one `draftReplay` rule (`src/lib/crm/style-draft.ts`), marks for waiting drafts, the email subject in the conflict box, the sample footer, `consumeRateOnce` with a release, `emptyWithoutVoucher` gated on voucher variables, and one `WhatsAppFilled` preview.
2. **Struk**: the spaced-domain rules, punycode, closed before paid, and DECISIONS kept in step.
3. **Stamp card reports**: `ledgerLabels(mode)`, `parseMemberFilters(params, mode)`, `customerFiltersFor(mode)`.
4. **Promo**: the spread rules move to `src/lib/crm/promo-spread.ts`, and `createQuickPromo` refuses a send now that reaches nobody before it ends.
5. **Counter**: the one-voucher sentence, the shift close notices, the stamp-mode refusal, and the ADR-035 rewrite.

## Definition of Done

- [x] Every open item above has a test that fails without its change. Mutation-checked: items 5, 7, 9, 11, 13 and 14.
- [x] Reverse cases: a scheduled promo and a number with room are not refused; points mode keeps levels, its sort and "Dapat dari pesanan"; a removable voucher keeps "Hapus dulu"; "kopi. com ya" stays a sentence (known edge in DECISIONS).
- [x] No migration and no ADR number: `rate_events` holds the nonce key as its own row kind.

## Verification

`npx tsc --noEmit`, `npx eslint .`, and the full `npx vitest run` on a throwaway PostgreSQL 16 (`TEST_DATABASE_URL`).

## Rollout

No migration, no env var. QA smoke on a local build before merge (`do-not-merge`), then on production after the deploy. Roll back by reverting the PR.

## Plan review

- The nonce key could have been a new column; a row of its own kind in `rate_events` needs no migration and is cleaned with the rest.
- The spaced-domain rule had two options from Hermes. I took "end, clause end, digit or slash after the ending" for the endings a sentence can start with, and kept the rest strict. That leaves "kopi. com ya" passing. A spaced dot on both sides ("kopi . com ya") is still refused, and the edge is written in DECISIONS.
- PM approved that option (option 1) on #609: the rule stops accidental promos, not an owner who works around it on purpose. Recorded in DECISIONS.

## Second push: the rest of the family

Asked by the owner's rule of one PR per family, before QA.

1. **The campaign form refuses a send that reaches nobody**, on the server, through the quick promo's rule (`reachRefusal`, `src/server/crm/send-reach.ts`). Entry points:
   - One-screen promo, "Kirim lagi", suggestion sheet (`createQuickPromo`): refused, as before, now through the shared function.
   - Campaign form "Kirim sekarang" and "Jadwalkan", and "Jadwalkan" on a draft (`scheduleCampaign`): refused; the draft stays a draft.
   - A group nobody can receive (counted on the send's channel and time): refused for now and for a schedule.
   - Nobody before the end: refused only for a WhatsApp promo sent now while WhatsApp is live.
   - A scheduled campaign that turns due (`runDueCampaigns`, CRM tick API): not refused, since nobody reads it; expiry and the result card explain.
   - Automations: not promo sends, outside the rule.
   - The audience count is now channel-aware: an email send counts email addresses and email consent.
2. **One live stamp count** (`liveStampsOf`, `src/server/crm/live-stamps.ts`): the member report's column, sort and range filter, its CSV, "Stempel beredar", and the CRM home's outstanding figure now agree with Daftar pelanggan and the customer page. Points mode keeps the cached balance.

Tests: `tests/crm-quick-promo.test.ts` (campaign-form matrix, email comparison group, source guard), `tests/crm-live-stamps.test.ts` (both modes). Mutation-checked.

Found on the way and fixed with it: `drawCampaignHoldout` drew an email campaign's comparison group from WhatsApp-eligible customers, so the count the form is checked on and the draw at send were different people. It now draws on the send's channel.

## Hermes's review of 7dd88827 (5606762688)

1. **Major, the struk link check.** `BOTH_SIDES_SPACED` read the whole `LINK_TLDS` list, so "Terima kasih . info menu ada di papan" was refused and a saved struk text fell back to the default at send. Every rule that reads an ending across a space now draws from one curated set, `SPACED_ENDINGS`; the long list applies only to an address written whole. `tests/fixtures/struk-sentences.ts` holds 24 ordinary struk sentences that must pass every rule. Run against main, 7dd88827 and this head: main refused 2 of them ("Terima kasih .info menu …", "Terima kasih .menu baru …", a space before the dot only), 7dd88827 refused 19, this head refuses none.
2. **Minor, badges.** A space before each "draf", "draf menunggu" and "diubah" mark, so the button's name reads "Email draf".
3. **Minor, doc comment.** `STAMP_MODE_REFUSAL` moved above `cashierRefusal`'s doc block.
4. **Nit, report page.** The programme, store names and export permission are read together, then the levels and the report.
- Advice on `consumeRateOnce`: its doc comment now says the provider's idempotency key is what stops a repeat going out twice.

## Hermes's re-review of 23960056 (5607059010 and 5607208183)

1. **Major, a line break (5607208183).** `SPACE_BEFORE_DOT` read `\s`, so "Terima kasih .\nID pesanan 123" was refused. It reads `[ \t]` now; `SPACED_DOMAIN` keeps `\s`, since "bit." then "ly" on the next line is a link. Eight multi-line sentences join `tests/fixtures/struk-sentences.ts`.
2. **Minor, short forms (5607059010).** `SPACE_BEFORE_DOT` and `SPACED_DOMAIN` share one reading, `SPACED_ENDING`: a never-word anywhere, a short form only where its clause ends, any case. "Terima kasih . ID pesanan" saves.
3. **The class, as a generated table.** `tests/wa-receipts.test.ts` builds every ending of `SPACED_ENDINGS` × six spacings × two cases × a sentence and six link forms, and reads each through every rule, on save and at send. A second table takes every other ending of `LINK_TLDS`: a struk word after a space is a sentence, written whole it is an address. Mutation-checked: `\s` back in `SPACE_BEFORE_DOT`, and the clause condition removed, each fail the table.
4. **Minor, toast count channel.** `channel` is required in `AudienceOptions` and `EligibleOptions`; the toast, the promo screen and the suggestion sheet name "whatsapp".
5. **Nits.** `crmOverview` and `pointsSummary` give no rupiah value for a stamp card, with a guard in `tests/crm-live-stamps.test.ts`; `pointsSummary` reads the programme in the same round as its sums; the `markCampaignScheduled` guard walks `src/` instead of running `grep`; `cashierRefusal`'s doc block touches its function.

## QA's local smoke of 28 Oct (#621, #622)

- **#621 (S3).** `sendQuickPromo` called directly, with the queue full, now refuses in the screen's sentence and saves nothing. The server already carried the screen's checks through `reachRefusal`; what was missing was a guard that calls the action: `tests/crm-send-quick-promo-action.test.ts`, with rows for a full queue without and with a 1-day voucher, nobody in the group, a free item not on the menu, WhatsApp off, and the reverse rows (a schedule, the development fake). Mutation-checked.
- **#622.** Four small notes fixed on their own paths, each with a guard (`tests/crm-622-small-notes.test.ts`). The CSV of Penilaian tamu stays open to a Manajer with `crm.read` (PM CRM): no change.

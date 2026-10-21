# CRM #400 fixes from the production persona test (#544)

## Problem

The CRM PM ran the five personas of spec §7 against production after #511 (report `servana-crm/uji-persona/400-lengkap/laporan.md`). The screens themselves are short, but the ways into them are not: sending a promo from Hari ini takes 7 taps instead of 4, the one-sentence promo 6 instead of 2, "Kirim lagi" 5 instead of 2, the birthday greeting 12 instead of one switch, and the starter pack 2 instead of 1. Some screens also say things that are not true: the old promo form marks a promo "Terkirim" with nothing sent, the voucher toast promises a guest can use a voucher they cannot see, the "Poin aktif" badge shows before the programme starts and after it is undone. The owner notices when each §10 task fits its click budget and every status on screen matches what happened. The issue also asks whether the nightly job can make ready suggestions for a merchant with five customers.

## Research

- **Entry points.** CRM Ringkasan's header button "Kirim promo" links to `/crm/messages`, not the promo screen (`crm/page.tsx:46`). Hari ini's customers card shows either "Mulai program poin" (a link to the programme page) or the ready cards, nothing else, and returns null when there are no cards (`_home/CustomersCard.tsx:24-45`). "Mau kirim apa?" exists only inside `QuickPromo` on `/crm/messages/promo` (`_ui/QuickPromo.tsx:163-186`). Confirmed.
- **Starter pack.** The card renders only on the programme page (`program/page.tsx:105`); Hari ini and Ringkasan link there (`CustomersCard.tsx:29-38`, `crm/page.tsx:72-84`). The pack skips every automation whose style WhatsApp cannot send yet (`server/crm/starter.ts:212-216`), so with WhatsApp off it creates none; the card says "Pesan otomatis menunggu WhatsApp tersambung" (`starter.ts:56`). Confirmed: the persona found "Pesan otomatis" empty.
- **Automatic messages.** Kirim pesan lists only automations that exist (`messages/page.tsx:347-374`); a new one needs a template and the "+ Pesan otomatis baru" form (`:376-440`). There is no switch per kind. Automations fire through `fire()` (`server/crm/messaging.ts:1018-1046`), which enqueues even when WhatsApp is off; those messages wait in the queue (ADR-035) and would go out late, all at once, when WhatsApp is connected.
- **Old promo form.** "Sekarang" schedules the campaign without looking at the sender (`crm/actions.ts:437-443`); the quick promo refuses it (`promo-actions.ts:38-39`). The row shows `CAMPAIGN_STATUS.sent` "Terkirim" whatever the counts (`messages/page.tsx:41-47`, `:135`). Its queued messages count toward the weekly cap (`server/crm/audience.ts:67-77`), which is why Rina and Budi dropped out. Confirmed.
- **Voucher toast.** One fixed sentence (`_ui/GiveVoucher.tsx:8`). The guest sees a voucher only with a verified session (`server/order/loyalty.ts:145-153`), which needs `otpSendingAvailable()` (`server/crm/providers/index.ts:84-91`). Confirmed.
- **"Poin aktif".** The badge and the checkbox read `readProgram().isActive` (`program/page.tsx:40,98-100,141`). `ensureProgram` creates the row active by default without `saved_at` (`server/crm/program.ts:61-62,95-130`), and undo restores `is_active` but clears `saved_at` (`starter.ts:287-307`). Guests get points only when `saved_at` is set and active (ADR-035, `loyalty.ts:142-143`). So the badge is true for a programme guests never see. Confirmed. Undo from Riwayat sets no message (`_ui/StarterPack.tsx:181-186`).
- **"Member".** `DEFAULT_TIERS[0].name` (`program.ts:29`), written by `ensureProgram` for each new merchant. Existing merchants keep their stored name (D9).
- **"Hadiah lainnya".** Opens whenever a programme is saved with tiers (`program/page.tsx:73,187`), which is every saved programme.
- **"Semua · 0".** `promoAudienceNote` names the filters but not how many were left out for no consent (`_lib/promo-send-block.ts:30-39`).
- **Focus ring.** `.admin :focus-visible` is `color-mix(primary 55%, white)` ≈ #8CA69F (`app/admin/studio.css:55-59`): 2.4:1 on #f5f3ef. CRM inputs get only a pale shadow (`crm.css:773-778`). Sub-tabs render from `crmTabs().sections` (`_ui/CrmTabs.tsx:42-50`). No desktop detail panel on the list (`customers/page.tsx:157-168` links each row to its own page).
- **Suggestions.** The tick's nightly step runs `refreshSuggestions` once per 20 hours per merchant with a programme row (`server/crm/maintenance.ts:93-108`). A card needs at least one customer after consent, number, cap and control group in one of three rules (`server/crm/suggestions.ts:23-28`): 3+ orders and 30–180 days away, a birthday in the next 7 days, or points expiring within 7 days. Customer count is not a condition. The test merchant's five customers are all new, have no birthday on file and earn points that expire in 12 months, so nothing qualifies; a merchant created today cannot get the lapsed card for 30 days.
- **Tests in the area.** `tests/crm-starter.test.ts`, `crm-tabs.test.ts`, `crm-promo-screen.test.ts`, `crm-quick-promo.test.ts`, `crm-suggestions.test.ts`, `crm-vocabulary.test.ts`, `crm-core.test.ts`.

## Principles that apply

`general.md` G2, G3, G4; `code.md` C4, C5, C6; `testing.md` T1, T2, T6; `frontend.md` F1, F3, F5; `data-security.md` D1 (every new query scopes by `merchant_id`), D9 (the "Pelanggan" and "Manajer toko" defaults apply to new merchants only). No migration. One risky path: `src/server/staff` (#550), which needs the owner's sign-off.

## Units

1. **Ways in (points 1, 2, 5).** Ringkasan's "Kirim promo" goes to `/crm/messages/promo`. Hari ini's customers card and Ringkasan get a "Mau kirim apa?" field and a "Kirim promo" link for staff who may send; the field opens the promo screen with `?kalimat=`, which reads the sentence on load. Both pages show the starter pack itself instead of a link. `promoHref` helper tested in `tests/crm-promo-screen.test.ts`; source guard that Ringkasan links to the promo screen.
2. **Honest promo status and Kirim lagi on Ringkasan (points 3, 6).** `campaignStatus()` says "Menunggu WhatsApp tersambung" (or "Menunggu dikirim") for a promo whose messages are all still waiting. The old form offers only "Simpan draf" while WhatsApp is off, and `saveCampaignAction` refuses "now"/"later" then. Ringkasan shows "Promo terakhir · Kirim lagi" for the newest sent promo. Unit tests for `campaignStatus`.
3. **Automatic message switches (point 4).** Five switches on Kirim pesan, shown whether or not WhatsApp is connected. Switching one on activates the merchant's automation of that kind or creates it in the Santai style. The starter pack creates its three automations even when their style is not ready yet. While WhatsApp is off, an active automation queues nothing, so no backlog goes out late. DB tests in `tests/crm-starter.test.ts` and a new `tests/crm-automation-switch.test.ts`.
4. **Honest copy (points 7, 8, 9, 10).** Voucher toast depends on `otpSendingAvailable()`. Badge and checkbox read the saved programme; undo from Riwayat confirms. `DEFAULT_TIERS[0]` becomes "Pelanggan" for new merchants. "Hadiah lainnya" folded. The promo screen counts customers left out for no consent and says how to record it. DB test for the count, unit tests for the copy.
5. **Focus, sub-tabs, desktop panel (point 11).** Focus ring solid primary (≈7:1); CRM inputs get a 2px ring. The sub-tab row goes; the pages it reached keep a link from their tab page. On wide screens a row opens a detail panel to the right of the list (`?pelanggan=<id>`), phones still open the full page. `tests/crm-tabs.test.ts` updated.
0. **#548 first, as its own commit.** A CRM-only member is sent from the Studio home to the first page their role opens (`studioLandingHref`), and `/mulai` links there, instead of the sign-up page that sent them back. Guard test `tests/studio-landing.test.ts`.
0. **#550 and #551 items 3–4 (PM decision, option A).** The starter "Manajer toko" role gets `crm.read` for new merchants only (`STARTER_ROLES`; existing roles untouched, no migration). Staff with `crm.read` alone get phone and email masked by the query (`0812****5678`, `j***@gmail.com`) on the list, the detail page and the reports; a full number still finds the customer. Customer downloads are for the owner (and platform staff) only, in the buttons and in `reports/export`. The owner sees and downloads full contacts, phone as `0812-3456-7890`. Permission labels say what each CRM permission shows. Tests in `tests/crm-contact-access.test.ts`, including that a `crm.read` response holds no raw phone or email.
6. **Suggestions answer.** DB test that a five-customer merchant gets a birthday suggestion once a consented customer has a birthday within 7 days. After Studio saves a birthday or a promo consent, suggestions refresh for that merchant, so the card appears without waiting up to 20 hours.

## Departures during the work

- #549 is point 4; #551 items 1–2 (Kirim promo link, "gratis croissant" for a dish not on the menu) and the `{{tier}}` label land in unit 1.
- Suggestions also refresh when Studio saves a birthday or a promo consent (unit 4), so the answer can be checked the same day.
- The feedback page's "Minta dihubungi" contact (PM decision): staff with `crm.read` alone see it in full only on feedback from a branch they manage, in the list and the file; elsewhere it is masked (`feedbackContact`). It is the contact the guest typed into the feedback and unmasks nothing on the customer pages.
- Sub-tab pages are linked from their tab's page by a "Lihat juga" line (`TabPages`); the desktop panel opens at 1100px and wider.
- A merchant with a saved programme but no points reward has no quick way to add one; Paket awal covers merchants that have not started (1 tap on Hari ini, Ringkasan or Poin & hadiah). Follow-up issue, to be done with #405.

## Definition of Done

- [ ] From Hari ini: Kirim promo → kelompok → hadiah → Kirim is 4 taps; sentence → Siapkan → Kirim is 2 + typing; starter pack is 1 tap.
- [ ] Ringkasan shows "Promo terakhir · Kirim lagi" when a promo was sent.
- [ ] Kirim pesan shows five switches before WhatsApp is connected, each can be switched on, with a note that nothing is sent until it is. The starter pack switches its three on.
- [ ] The old form cannot send while WhatsApp is off; a promo with nothing sent never says "Terkirim".
- [ ] Voucher toast before WhatsApp: "Voucher tersimpan. Tamu bisa memakainya setelah WhatsApp tersambung."
- [ ] "Poin aktif" only for a saved, active programme; gone after undo.
- [ ] New merchants' first level is "Pelanggan"; "Hadiah lainnya" folded.
- [ ] "Semua · 0" explains customers without promo consent are not counted.
- [ ] Focus ring ≥3:1; no sub-tab row; desktop detail panel.
- [ ] Tests named in the units exist and fail without the change.

## Verification

`npm run lint`, `npm run typecheck`, `npx vitest run` (DB suites against a local throwaway PostgreSQL, one at a time with `--maxWorkers=1`), `npm run build`. Contrast computed for the new ring colour.

## Rollout

No migration, no env var. Existing merchants keep "Member" until the owner renames the level (D9). Automations already active while WhatsApp is off stop adding to the queue; messages already queued stay as they are. Roll back by reverting the PR.

## Plan review

- Coherence: units 1–5 map to the eleven points; unit 6 answers the question.
- Feasibility: every unit reuses existing helpers (`StarterPack`, `SendAgain`, `promoAudience`, `ensureStyleTemplate`, `refreshSuggestions`). No new table or column, so no migration.
- Rules: new queries scope by `merchant_id`. No money path. The automation guard changes queueing only while WhatsApp is off, which is what the switch note promises.
- Risk: `src/server/staff` (roles, permission labels) is a CODEOWNERS path, added with #550. The diff will be close to the 1,000-line guide; it stays one PR because the issue is one persona fix and the owner asked for one PR.
- Finding applied: `StarterPack` must stay mounted after the apply refreshes the page, or its "Batalkan" toast disappears; Hari ini and Ringkasan render it always (card null once saved), and the apply revalidates Hari ini too.

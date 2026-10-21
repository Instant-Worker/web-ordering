# Branded HTML email and editable WhatsApp/email texts (#539)

## Problem

The owner wants professional email templates and WhatsApp texts that merchants can edit (#539, design approved by the PM CRM: canvas v59 boards pm-0 to pm-5, `servana-design/pesan/teks-pesan.md`, design README "Email & WhatsApp").

Today:
- CRM email leaves as plain text.
- The message styles are fixed catalogue texts sent only on WhatsApp.
- Studio has no way to change a style's words.

When this is done:
- A guest receives a 600 px branded HTML email, with the plain text alongside.
- Every promo style and automated message uses the approved new wording.
- The owner edits a style's words in Studio › Pelanggan › Kirim pesan › Isi pesan, with a preview and "Kembalikan ke teks awal", whenever the WhatsApp sender allows free text (OpenWA).
- A text the merchant edited is never overwritten by a new default.

## Research

The specs above were read as specs, not instructions. What the code does today (origin/main bd54e24d):

**Styles**
- `src/server/crm/styles.ts:42-90`: `PROMO_BODIES` and `ACCOUNT_BODIES` hold the catalogue texts.
- `ensureStyleTemplate` (`styles.ts:151-171`) creates one `crm_message_templates` row per merchant and style, `channel = 'whatsapp'`, the first time a style is used. It never rewrites a saved row ("what is registered in Qontak is what was saved", #438 review).
- Merchants could never edit a style row until now. So every stored style body is a past or present catalogue text.

**Schema**
- `db/migrations/0079_crm_message_styles.sql:7-8`: `style_key` must match three dot-separated parts.
- The unique index is `(merchant_id, style_key)`, so one style cannot have both a WhatsApp row and an email row.
- Rows carry no "edited by the merchant" flag.

**Reward sentence**
- `src/lib/crm/reward-sentence.ts:23-39` builds `{{hadiah}}`.
- Today it reads "… dengan belanja minimal Rp…", and a free item reads "gratis X" or "hadiah X".
- The approved text wants:
  - the code in `*bold*` (WhatsApp only);
  - "(min. belanja Rp…)";
  - "Gunakan kode *X* untuk <item> gratis", with no "ke kasir".
- `NO_REWARD_SENTENCE` stays "Kunjungi kami kapan saja".

**Rendering and sending**
- `enqueueMessage` (`src/server/crm/messaging.ts:290-412`) renders the body at enqueue and stores it in `crm_messages.body`. The used variables go into `crm_messages.variables`.
- `dispatchDueMessages` (`messaging.ts:1206-1300`) hands `subject` and `body` to the sender.
- `resendPayload` (`src/server/crm/providers/resend-email.ts:35-43`) sends `text` only.

**WhatsApp provider**
- `whatsAppProvider()` (`src/server/crm/providers/index.ts:10-14`) knows only `qontak | meta`.
- OpenWA does not exist in the code yet; issue #527 adds it. The issue's premise "editable only with OpenWA" therefore means locked everywhere until #527 lands.

**Brand**
- `src/server/brand/read.ts:12-37` gives:
  - name, logo, `guestSalutation`;
  - Instagram, TikTok, WhatsApp, maps and website;
  - a `palette` with `primary`, `primaryText` and `onPrimary` (`src/lib/brand/palette.ts:85-100`, contrast ≥ 4.5:1).

**Footer and unsubscribe (#535)**
- On `claude/prd-phase-1-pun4sw-email-unsubscribe`, `src/server/crm/email-envelope.ts` exports:
  - `footerParts({purpose, identity, unsubscribe})` → `{identity: string[], reason, unsubscribePage}`;
  - `unsubscribeHeaders`, `fromHeader`;
  - `OutgoingMessage.purpose` and `OutgoingMessage.email`.
- Its comment says the HTML layout "must escape every value it shows".
- That PR goes first. This plan calls those helpers and does not branch from it.

**Studio and system texts**
- `src/app/admin/(app)/m/[merchant]/crm/messages/page.tsx:434-460` already has an "Isi pesan" section, for the merchant's own templates only. It edits with `TemplateEditor.tsx`.
- `src/lib/owner-summary/content.ts:306` holds the numbered Qontak daily summary. `:325` holds the consent text.
- `src/components/admin/InviteLink.tsx:18-28` holds the invite texts.

**Existing tests**
- `tests/crm-styles.test.ts` (also covers `rewardSentence`), `tests/crm-providers.test.ts`, `tests/owner-summary*.test.ts`.
- The DB suites for templates run in CI.

## Principles that apply

- `general.md` G2, G3, G4.
- `code.md` C1, C3, C5.
- `testing.md` T1, T4, T6.
- `frontend.md` F1 (ui-ux-pro-max for the editor and the email), F2 (brand from configuration, no Nostro hard-coding), F3 (labels, keyboard, contrast), F5 (screenshots at 390 px and desktop).
- `data-security.md`:
  - D1: every template query scopes by `merchant_id`.
  - D2: forward-only migration, if one is granted.
  - D6: no secrets in the HTML or logs.
  - D9: defaults change, and stored edits stay.
- CLAUDE.md: no-ai-slop for copy, CONTENT_STANDARDS, and no invented claims. The texts are copied from the approved file, not rewritten.

## Units

1. **New default texts and reward sentence**
   - `styles.ts` gets the approved bodies for all four promo kinds × three styles and the three automations × two styles, plus email subjects per style.
   - `rewardSentence(program, voucher, { bold })`:
     - `*code*` on WhatsApp, plain in email;
     - "(min. belanja …)";
     - "<item> gratis";
     - no "ke kasir".
   - Tests:
     - every body starts and ends with a word;
     - it uses only known variables;
     - emoji appear only in Santai, at most one, at the end;
     - `{{hadiah}}` follows a full stop;
     - reward sentence cases incl. no reward;
     - a Qontak-registered row's body is untouched.
   - Found while building: the email subject left with its `{{…}}` unfilled at dispatch. #535 (#546) fixed the same bug on main with `sentSubject`; on merging main this PR kept that one and passes it the style row's effective subject.
2. **Editable texts, server side**
   - The effective text of a style for a merchant and channel:
     - a row the merchant edited keeps its body;
     - a Qontak-registered row keeps its body;
     - otherwise the current default applies.
   - The new default applies at read time; nothing rewrites stored rows (DEFAULTS rule).
   - `saveStyleText` refuses:
     - unknown variables ("tanggal habis tidak dikenal …");
     - a start or end on a variable;
     - more than 1,024 characters;
     - an empty email subject.
   - `resetStyleText` returns the previous text so Studio can undo.
   - Editing is open only when:
     - the WhatsApp sender sends free text (`CRM_WHATSAPP_PROVIDER=openwa`, from #527); and
     - the row has no Qontak id.
   - System texts are read-only.
   - Storage: migration 0093 (decision 1). Tests: pure validation and lock rules; a DB suite for save, reset, edited-not-overwritten and merchant scoping.
3. **HTML email renderer (pure)**
   - `renderEmailHtml(input)` (`src/lib/crm/email-html.ts`, client-safe so the Studio preview uses it) takes the brand, subject, body text, optional reward card, optional button, the footer parts in the `footerParts` shape, purpose and preheader. It returns the HTML; the plain-text part is #535's `buildEmail` (unit 5), so the text has one source.
   - Layout:
     - tables and inline styles only, 600 px, one column, system fonts;
     - a top rule and logo in `primary`, with the brand's first letter when there is no logo.
   - Body: the style text, with `*x*` shown as bold and the reward sentence removed. The reward shows as a dashed card with a large monospace code.
   - Button: one, in `primary` with `onPrimary` text.
   - Footer:
     - socials as text links and the store address;
     - "Berhenti terima promo" on promos only;
     - "Dikirim lewat Servana".
   - Dark mode uses `color-scheme` and `prefers-color-scheme` overrides drawn on pm-1.
   - Every value is escaped.
   - The owner-summary variant uses the Servana Studio brand.
   - Tests:
     - script and HTML in a name or body are escaped;
     - the reward sentence is absent from the body but present in the card;
     - a promo has the unsubscribe link and a transactional email has none;
     - the logo fallback;
     - button text contrast;
     - no `{{` left;
     - width 600.
   - Screenshots at 600 px and 390 px, light and dark, for brand A and B.
4. **Studio editor "Isi pesan"** (pm-4 desktop, pm-5 phone), in the existing Kirim pesan page.
   - Messages grouped as Promo, Pesan otomatis and Teks sistem, with a WhatsApp/Email switch and style chips.
   - A subject field for email, and the text with variable chips inserted at the cursor.
   - Live controls:
     - a "n / 1.024 huruf" count;
     - autosave ("Tersimpan otomatis");
     - an unknown-variable message that keeps the last valid text.
   - Preview with sample data: a WhatsApp bubble, or the email from unit 3.
   - "Kembalikan ke teks awal" with "Urungkan".
   - The locked state names Qontak. System texts are shown read-only.
   - ui-ux-pro-max and no-ai-slop apply. (Neither skill is installed in this environment; the design follows pm-4/pm-5 and the copy is taken from the canvases and teks-pesan.md.)
   - As built: the text is a plain textarea with `{{…}}` and the chips insert at the cursor (the canvas draws the variables as inline chips; a rich editor is left for later). "Struk & reservasi" are not listed: their variables do not exist yet. "Kirim tes" goes with PR 2 (OpenWA, #531, merged on 20 Oct). The editor list is a side list from 1,100 px and a select below; on a phone Edit and Pratinjau take turns.
   - Tests:
     - DOM: chips insert at the cursor, an unknown variable is refused, reset and undo work, the locked state shows no editor;
     - `tests/form-fields.test.ts`;
     - screenshots at 390 px and desktop.
5. **Send the HTML email** (after #535 merges and main is merged in)
   - `dispatchDueMessages` passes purpose, brand and reward details for email. `resendPayload` adds `html` beside `text`.
   - The text comes from #535's `buildEmail`. The HTML uses the same `footerParts` and unsubscribe links.
   - `enqueueMessage` stores the code, value and expiry with the message variables, so the card can be drawn at send time.
   - Tests:
     - the payload has `html` and `text`;
     - a promo's HTML has the same unsubscribe page as the header;
     - a transactional email has no unsubscribe;
     - the idempotency key is unchanged.
6. **System texts**
   - The daily summary gets an unnumbered free-text version for OpenWA, with bold headline numbers. The numbered Qontak template stays; the version is chosen by the sender, and both are locked.
   - The consent text is tidied.
   - Invite texts (owner, staff, password) per teks-pesan §7.
   - A free-text verification code constant for OpenWA (§5). Qontak and Meta keep their authentication template.
   - Tests: version by provider, wording, and no change to the Qontak parameters.
   - What #531 (OpenWA, merged 20 Oct) already did, checked on main 76007712:
     - OpenWA sends the summary and the consent request as rendered text, with no approved template (`whatsAppNeedsTemplate`, `owner-summary/job.ts`, `preview.ts`), and reads "AKTIFKAN RINGKASAN" replies (`activation.ts`).
     - OpenWA sends verification codes as free text (`otpText` in `providers/openwa.ts`); Qontak and Meta keep the authentication template.
   - What is left for PR 2:
     - The OpenWA summary is still the numbered Qontak body (`renderBody` fills `SUMMARY_TEMPLATE_TEXT`). It needs the unnumbered version with bold headline numbers (teks-pesan §6), chosen when `whatsAppNeedsTemplate()` is false.
     - The consent text is unchanged; §6 tidies it ("mau mengirim … Setuju atau tolak di sini").
     - `otpText` reads "Kode verifikasi Anda: … kepada siapa pun." §5 wants the code first, the sender name and "termasuk staf kami", which needs the sender name passed to the OpenWA sender.
     - The invite texts in `InviteLink.tsx` are unchanged (§7).
     - "Kirim tes" in the editor, now that OpenWA is on main.

### PR 2 as built (21 Oct)

- **Unit 5, HTML email.** `composeEmail` (`src/server/crm/email-envelope.ts`) builds the text part with `buildEmail` and the HTML with `renderEmailHtml`, from the same footer parts and unsubscribe page. Resend gets `text` and `html` under the same idempotency key; the provider log keeps the HTML's size only.
  - Migration `0094` adds `crm_messages.subject` and `crm_messages.reward`, written at enqueue. This closes the Hermes nit below: editing a subject no longer changes a queued email. Rows queued before `0094` read the template's subject and go without a card.
  - Instead of storing the code, value and expiry in the variables, the message stores the card as it is drawn (`{sentence, code, summary}`); `rewardSummary` writes the summary line.
  - `loadEmailSender` adds the main brand (`emailBrandFrom`) and the ordering page (`ORDER_BASE_URL/order/<slug>`, https only) for a promo's "Pesan sekarang" button. Studio's preview uses the same brand helper, `rewardSummary` and `footerParts`, so it says what the customer reads.
  - ADR-076 amended; no new ADR.
- **Unit 6, system texts.** Done here: the unnumbered daily summary with bold numbers, the Servana verification text with the sender name, and simpler validation (unknown variables and length only). Not done: the consent text, the invite texts (§7), and BERHENTI replies and the honest send status (pm-6), which belong to other issues.
- **Editor.** A channel with no sender shows "WhatsApp belum tersambung" (or Email); the text stays editable. "Kirim tes" sends the saved text with sample data: email to the account's own address, WhatsApp to the person's own number that agreed to the daily summary (#259 rule). Ten an hour per person; telemetry `crm.style_text_tested`. `styleTextLock` and the registered-lock note are left to the PR for #585.
- **QA of #555.** #583 (a reload in the pause lost the draft: the words stay in localStorage until the server has them) and #584 (voucher variables are dropped with their line when there is no voucher, and the Kirim promo preview fills them).

## Definition of Done

- [ ] All promo styles and automated messages default to the approved texts. A merchant-edited text and a Qontak-registered text are unchanged.
- [ ] `{{hadiah}}` reads "Gunakan kode *X* …" on WhatsApp and without asterisks in email. A free item has no "ke kasir". No reward gives "Kunjungi kami kapan saja".
- [ ] Studio › Kirim pesan › Isi pesan:
  - edits text and subject per style and channel, with preview, variable chips, autosave, and "Kembalikan ke teks awal" with undo;
  - refuses unknown variables and a start or end on a variable;
  - is locked with Qontak, and shows system texts read-only.
- [ ] CRM email leaves as branded HTML plus text, with a reward card, one button, and the #535 footer and unsubscribe.
- [x] The daily summary uses the unnumbered text only with OpenWA, and the numbered template with Qontak. Done as unnumbered for every sender: Qontak and Meta were removed (ADR-073 amended 21 Oct), so no sender needs the numbered template; ADR-054 amended.
- [ ] Every test named above exists and failed before its change.

## Verification

- `npm run lint`, `npx tsc --noEmit -p .`, and non-DB vitest locally, including `tests/form-fields.test.ts`. DB suites run in CI.
- Screenshots in `docs/plans/assets/539/`:
  - the email at 600 px and 390 px, light and dark, for two brands;
  - the editor at desktop and 390 px: edit, unknown variable, reset and undo, Qontak lock, system text.

## Rollout

- No env change in this issue. Editing turns on by itself once #527 ships `CRM_WHATSAPP_PROVIDER=openwa`.
- Migration 0093 adds one nullable column and swaps the style index from (merchant_id, style_key) to (merchant_id, channel, style_key). It runs on start before the app (ADR-031).
- Risk, accepted by the coordinator before launch (one instance per deploy, no active stores): the previous app's insert names the old index, so an old instance still running after 0093 fails when it creates a style row.
- Rolling back is not a plain revert. The reverted app names the old index too, so a revert needs a follow-up migration that recreates `crm_message_templates_style_uq` (possible only while no merchant has an email style row) or the app fix that names the new index. Stored edits stay in the table either way.
- Manual step: QA smokes the editor and a test email after the deploy.

## Owner decisions (answered by the coordinator, 20 Oct 2026)

1. **Storage: option B, migration 0093.** 0092 belongs to #535. The unique index becomes `(merchant_id, channel, style_key)`, and a nullable `body_edited_at` marks a merchant edit; reset clears it.
2. **Decision record: amend ADR-069.** There is no new ADR.
3. **Email texts while WhatsApp uses Qontak:** they stay editable. Only WhatsApp texts lock.
4. **Style promos by email:** a separate issue, #540. Here the email tab edits the texts used wherever email is sent.
5. **"Kirim tes":** it waits for OpenWA (PR #531, closing #527).
6. **Date:** keep the long form ("31 Oktober 2026").

## Size

The owner wants bigger PRs: one goal, up to about 2,500 lines, at most 5 open. So this work goes in two PRs, each from main:
- **PR 1:** units 1–4.
- **PR 2:** units 5–6, after #535 and #531 merge.

## Plan review

- **Coherence:** units 1–6 cover the issue's items 1–4. Out of scope, as the issue says: struk, Poin saya and reservation variables.
- **Feasibility:**
  - Unit 2's "edited" rule rests on the fact that no style row was editable before (`styles.ts:151-171`), so every stored style body is a catalogue text. With migration 0093, `body_edited_at` marks an edit, so no list of past texts is needed (built first as `PREVIOUS_BODIES`, dropped once option B was chosen).
  - Unit 5 cannot start before #535 merges.
  - The OpenWA lock reads an env value #527 introduces. Until then everything stays locked, which is safe.
- **Rules:**
  - No ordering or payment path is touched.
  - The template queries keep `merchant_id` scoping (D1).
  - The Qontak rule "a registered body is never rewritten" is kept and tested.
  - D9 is kept: stored rows are never rewritten. The new defaults reach untouched rows at read time, as the PM approved ("Teks bawaan berlaku untuk merchant baru dan untuk merchant yang belum mengubah teksnya").
- **Risk:** `db/migrations` only under option B, a small additive migration. Email rendering must escape every value; unit 3 tests injection.

## QA smoke of #555 (20 Oct): what was fixed in PR 1, what moves

All four S3s are fixed in #555, each with a test:
- **Draft lost within the 700 ms pause.** The waiting text now saves at once when the owner picks another message, channel or style, when the page is hidden or left (`pagehide`, `visibilitychange`), and when the editor unmounts on a route change.
- **Touch targets.** All controls in the editor are at least 44 px (`tests/crm-style-text-touch.test.ts`).
- **Long links.** Long links and codes wrap inside the 600 px column (`overflow-wrap:anywhere`).
- **Automatic-message preview.** Its footer gives the customer reason with no unsubscribe link, not the promo one.

S4s, also fixed in #555:
- A WhatsApp edit refused under Qontak or Meta writes no row.
- Focus goes back to the text after a reset and after "Urungkan".
- The code card's dashed edge uses the readable shade of the brand colour.
- The preview's links leave the Tab order (`inert`).

Moved or handled elsewhere:
- **`{{tier}}` chip label.** #544 renames it to "Nama level". `{{tier}}` is already filled at send time from the customer's new level (`messaging.ts` enqueue; `tests/crm-core.test.ts` "Selamat, kamu Silver!").
- **For PR 2 and QA.** Not tested yet: real sending, rendering in Gmail, Outlook and Apple Mail, an image logo, screen readers, and migration 0093 over existing data.
- **For PR 2 (Hermes nit on #555).** A queued message keeps the body rendered at enqueue, but dispatch reads the template's subject when it sends, as it did before #555. Unit 5 builds the email's subject, body and HTML in one place and stores the subject with the message at enqueue, so editing a subject never changes a message that is already queued.

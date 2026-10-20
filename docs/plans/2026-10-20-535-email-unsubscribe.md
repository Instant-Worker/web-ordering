# CRM email: one-click unsubscribe, suppression, footer and header safety (#535)

## Problem

The owner asked, on 20 Oct 2026, that CRM email carry an unsubscribe link and look professional, and that its security be checked and built. Today a marketing email leaves through Resend as a bare text body with no unsubscribe, no sender identity, and nothing that stops it reaching an address that bounced or complained. Gmail and Yahoo's bulk-sender rules expect one-click unsubscribe (RFC 8058) on promotional mail. UU PDP expects withdrawal of consent to be as easy as giving it.

When this is done:
- **Guests** see an unsubscribe link and the merchant's identity in every promo email, and stop promo mail in one click.
- **The owner** sees bounces and complaints stop further sends.
- **Mailbox providers** see the headers they ask for.

The HTML layout is designed separately. This plan keeps the email plain text with a minimal text footer.

## Research

What `main` (23f2b59f) already has:

- **Resend adapter.** `src/server/crm/providers/resend-email.ts`.
  - `resendConfig` (`:24`) reads `RESEND_API_KEY`, `CRM_EMAIL_FROM`, the optional `CRM_EMAIL_REPLY_TO` and `RESEND_BASE_URL`.
  - `resendPayload` (`:37`) sends `from`, `to`, `subject` and `text`, plus `reply_to` when set. It sends no `headers` and no `html`. `from` is the env value as written, never checked.
  - The CRM message id is the `Idempotency-Key` (`:62`).
  - No `checkStatus`, so an email's status never moves past `sent`.
  - Tests: `tests/crm-providers.test.ts:313` ("Resend email adapter"): payload, idempotency key, key scrubbing.
- **Consent model.** Migration `0020_crm.sql:82`.
  - `crm_consents` is an append-only history per customer, channel and purpose (`marketing` only). Its `source` CHECK already includes `'unsubscribe'` (`:89`).
  - `crm_current_consents` (`:96`) is the latest row.
  - `recordConsent` (`src/server/crm/customers.ts:190`) writes a row only when the state changes, so a repeat is already a no-op.
- **Marketing gate at enqueue only.** `enqueueMessage` (`src/server/crm/messaging.ts:317`):
  - It suppresses a marketing message without current consent (`:373-381`, reason `no_consent`).
  - Nothing checks again at send time: `dispatchDueMessages` (`messaging.ts:1234`) sends whatever is queued.
  - A customer who withdraws after a campaign is queued still gets it. This is a real gap (G2).
- **No suppression of addresses.** There is no table or check for bounced or complained addresses, and no Resend webhook. `crm_messages` has `delivered`, but nothing sets it for email.
- **Footer identity.** There is no merchant-level postal address or contact email.
  - Stores have `address` and `phone` (`0001_initial_schema.sql:28-29`).
  - The sender name per customer exists (`senderNameForCustomer`, `src/server/crm/sender-names.ts`, ADR-069).
  - `CRM_EMAIL_REPLY_TO` is one value per deployment.
- **Patterns to reuse.**
  - Webhook with a secret and redacted raw events: `src/app/api/whatsapp/qontak/inbound/route.ts`, `src/server/crm/providers/qontak-inbound.ts` (`timingSafeEqual` over digests, masking), and `whatsapp_inbound_events` (`0070`, unique per provider id, kept 90 days).
  - Public token page with an answer action: `src/app/admin/ringkasan-harian/setuju/[token]/` (`smallFormTooLarge`, D10).
  - Public base URL: `ORDER_BASE_URL` / `SITE_URL` (`src/lib/marketing/site-url.ts`, `src/server/stores/qr.ts:19`).
  - Waiting without failing: `ProviderNotConfigured` (`src/server/crm/sender.ts`) keeps a message queued with a reason.

Claims in the request that hold: no unsubscribe, no suppression, no webhook, no footer, `from` not validated. One addition the request did not name: consent is not re-checked at send time. It is fixed in Unit 5.

## Principles that apply

- `data-security.md`:
  - D1: every query is scoped by `merchant_id`.
  - D2: one forward migration; its number comes from the coordinator.
  - D5: webhook idempotent by event id; unsubscribe POST idempotent.
  - D6: two new secrets, only in env and `.env.example` placeholders.
  - D7: Resend's webhook details marked ASSUMPTION where not confirmed.
  - D8: raw events kept, redacted.
  - D10: the public page's action runs `smallFormTooLarge` first.
- `testing.md`:
  - T1/T3: rejection paths for the token, the signature, replays and a suppressed send.
  - T4: break the token check once and see it fail.
  - T6: DB suites run in CI.
- `code.md` (strict TS, no new package; Svix verification is written with `node:crypto`).
- `frontend.md`: the one public page; copy goes through `no-ai-slop` and `docs/CONTENT_STANDARDS.md`, in Indonesian.
- `general.md` G6: auth-like token, public webhook and migration, so owner sign-off.
- CLAUDE.md: validate external data at every boundary; keep raw events redacted; never invent provider details.

## Units

Test first in each unit. Units 1, 2 and 6a are pure and run locally. Units 3–6b need the database and run in CI.

1. **Signed unsubscribe token** (`src/server/crm/unsubscribe-token.ts`, `tests/crm-unsubscribe-token.test.ts`).
   - `signUnsubscribeToken({merchantId, customerId, channel})` and `readUnsubscribeToken(token)`.
   - Token format: `v1.<base64url(json)>.<base64url(HMAC-SHA256)>`, signed with `CRM_UNSUBSCRIBE_SECRET` (at least 32 characters, else treated as unset). Compared with `timingSafeEqual`.
   - It has no expiry: an unsubscribe link has to work for as long as the email is in someone's inbox.
   - It is not enumerable: changing any id breaks the MAC.
   - Tests: round trip; tampered id, channel or version; wrong secret; short or unset secret; malformed input; a token for another merchant does not verify for this one.
2. **Email envelope** (`src/server/crm/email-envelope.ts`, `resend-email.ts`, `tests/crm-email-envelope.test.ts`, extend `tests/crm-providers.test.ts`).
   - **From.** The display name is the merchant's sender name, the address is `CRM_EMAIL_FROM`'s.
     - The address is parsed and its domain checked against `CRM_EMAIL_FROM`.
     - A display name has CR, LF, quotes and angle brackets removed and is quoted.
     - A bad `CRM_EMAIL_FROM` makes `resendConfig` return null, so email is not live.
   - **Headers.** For marketing, `List-Unsubscribe: <https://…/api/crm/email/unsubscribe/<token>>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
     - Every header value is refused if it contains CR or LF.
     - No `mailto:`: nothing receives mail for us, and Gmail's rule needs only the https one-click (see Plan review).
   - **Footer** (text):
     - Every email: sender identity (name, plus address and contact per the owner decision below).
     - Marketing: why the customer gets it ("Anda menerima email ini karena setuju menerima promo dari X") and the link to the page.
     - Transactional: a line on why it arrived, and no unsubscribe.
   - `resendPayload` sends `text` always, `headers`, `reply_to`, and never `html` (a test pins that).
   - Subject: CR and LF are refused.
3. **Migration** (number from the coordinator; `npm run db:types`).
   - `crm_email_suppressions`:
     - unique per `merchant_id` and address;
     - `reason` is one of `hard_bounce` or `complaint`;
     - keeps the event id that caused it.
   - `crm_email_events`: the Resend webhook, unique per Svix message id. Columns: type, `provider_message_id`, the redacted payload, `outcome`, `merchant_id` (null until matched), `received_at`.
   - `crm_unsubscribe_log` (the audit row):
     - columns: merchant, customer, channel, `action` (`withdraw` or `undo`), `via` (`one_click`, `page`, `complaint`), `changed` (whether consent moved), `at`;
     - no IP and no token kept.
   - Consent sources: no change. Both a withdrawal and an undo are recorded with `source = 'unsubscribe'`, and the log row says which.
4. **Unsubscribe service and routes.**
   - `src/server/crm/unsubscribe.ts`: `withdrawEmailMarketing` and `undoEmailWithdrawal` take a token and run in one transaction: token check → `recordConsent` → log row. Both are idempotent: repeating one changes nothing and still answers success.
   - `POST /api/crm/email/unsubscribe/[token]`: the RFC 8058 one-click.
     - No cookie, no redirect, `200`.
     - Rate-limited per IP; a body over 1 KB is refused.
     - An invalid token gets `404` without saying why.
   - `GET` on the same URL: `303` to the page. A link scanner's GET never unsubscribes.
   - `src/app/admin/email/berhenti/[token]/page.tsx` plus a server action (`smallFormTooLarge` first). Under `/admin` because `tests/form-size.test.ts` allows server actions only there, as the summary consent page (`/admin/ringkasan-harian/setuju`).
     - The page says "Berhenti terima email promo dari <merchant>" and has a confirm button.
     - After withdrawing: an "Batalkan" (undo) button.
     - An invalid link gets a neutral message. `robots: noindex`.
   - DB tests (`tests/crm-unsubscribe.test.ts`):
     - a withdrawal writes one consent row and one log row;
     - a repeat writes no consent row;
     - undo grants consent again;
     - another merchant's token does not touch this merchant;
     - a GET does not unsubscribe.
5. **Send-time gate** (`messaging.ts` `enqueueMessage` and `dispatchDueMessages`).
   - At enqueue: an email to a suppressed address is suppressed (`email_suppressed`).
   - At dispatch, a marketing email is checked again for current consent and suppression and is marked `suppressed` (`no_consent` / `email_suppressed`) instead of sent. This closes the gap above.
   - A hard-bounced address is skipped for transactional email too. A complaint stops only marketing.
   - A marketing email waits in the queue (`ProviderNotConfigured`-style, no attempt used) while the token secret or an https public URL is missing, so a promo email never leaves without its unsubscribe.
   - The envelope from Unit 2 is built here, with the merchant name and footer data read in the same query.
   - DB tests:
     - consent withdrawn after queueing is never sent;
     - a suppressed address is never sent;
     - transactional mail to a complained address still goes;
     - without the secret, marketing waits and transactional goes;
     - the payload carries the headers and footer.
6. **Resend webhook.**
   - **(a) Signature** (`src/server/crm/providers/resend-webhook.ts`, pure tests).
     - Svix scheme: HMAC-SHA256 with the base64-decoded `whsec_` secret over `svix-id.svix-timestamp.body`, matched against any `v1,` signature in `svix-signature`.
     - The timestamp must be within 5 minutes.
     - `RESEND_WEBHOOK_SECRET` unset keeps the webhook closed.
     - Payload parsing is narrow: `type`, `data.email_id`, `data.to`, and for a bounce `data.bounce.type`.
   - **(b) Route and processing** (`src/app/api/crm/email/resend/route.ts`).
     - Order: rate limit per IP → size cap → signature (`401`, nothing stored) → store the event, redacted.
     - The event id is the dedupe key. A replay is acknowledged and changes nothing.
     - The event is matched to its message by `provider_message_id`, which gives the merchant and customer.
     - `email.delivered` moves `sent` to `delivered`.
     - A permanent `email.bounced` suppresses the address (`hard_bounce`) and fails the message. A transient one is only stored.
     - `email.complained` suppresses (`complaint`) and withdraws email marketing consent, logged with `via = complaint`.
     - An unmatched event is stored as `unknown_message`.
     - Retention: 90 days, as `whatsapp_inbound_events`, via the existing CRM tick.
   - DB tests:
     - each type;
     - replay;
     - a bad signature stores nothing;
     - another merchant's message only touches that merchant.
7. **Docs.**
   - `docs/INTEGRATIONS.md` Resend section: headers, webhook URL and events to subscribe to, assumptions.
   - The DNS checklist:
     - SPF includes Resend's sending host;
     - the three DKIM records Resend gives are published;
     - DMARC starts at `p=none` with `rua`, then moves to `quarantine`;
     - the unsubscribe host is https.
   - `docs/DECISIONS.md`: a new ADR, number from the coordinator, amending ADR-035.
   - `.env.example`: placeholders for `CRM_UNSUBSCRIBE_SECRET` and `RESEND_WEBHOOK_SECRET`.

## Definition of Done

- [ ] Every marketing email carries `List-Unsubscribe` (https) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, and its footer has the identity, the reason and the link. A transactional email has the identity and its reason, with no unsubscribe.
- [ ] One-click POST and the page both record `granted = false` in `crm_consents` and a log row. A repeat changes nothing. Undo grants consent again.
- [ ] The token is HMAC-signed, scoped to merchant + customer + channel, and refuses tampering, a wrong or short secret, and malformed input.
- [ ] No marketing email is sent to a withdrawn, hard-bounced or complained address, whether the change came before enqueue or between enqueue and send.
- [ ] The Resend webhook verifies the Svix signature, stores events redacted and once per event id, and applies delivered, bounced and complained.
- [ ] `from` uses `CRM_EMAIL_FROM`'s domain. CR and LF cannot reach a header or the subject. No `html` is sent.
- [ ] The DNS checklist and the two env vars are documented, with no values.
- [ ] Each new test fails without its change. The token check was broken once on purpose (T4).

## Verification

- Locally: `npx tsc --noEmit`, `npm run lint`, `npx vitest run` (non-DB). Covers the token, envelope, Resend payload and Svix tests.
- In CI: the DB suites `tests/crm-unsubscribe.test.ts`, `tests/crm-email-webhook.test.ts`, and the extended `tests/crm-messaging*` cases.
- Manual, after the secrets are set: send one promo email to a Gmail inbox, check that "Unsubscribe" shows next to the sender and that clicking it records the withdrawal. Send one to `bounced@resend.dev` and check that the address is suppressed.

## Rollout

- **Migration.** One additive migration (new tables only). It is safe while the previous version serves.
- **Env.** Owner sets these in Coolify; manual steps in the PR:
  - `CRM_UNSUBSCRIBE_SECRET`: a random value of at least 32 characters.
  - `RESEND_WEBHOOK_SECRET`: the `whsec_…` value from Resend's webhook page.
- **Resend.** Owner adds the webhook at `https://<host>/api/crm/email/resend` for `email.delivered`, `email.bounced` and `email.complained`.
- **Until the unsubscribe secret is set,** marketing email waits in the queue and transactional email goes.
- **DNS.** The owner checks the DNS records against the checklist.
- **Rollback.** Revert the PR through a new PR. The tables stay, and are unused.

## Plan review

- **Coherence.** Units 1–2 give the headers and footer, 3–4 the withdrawal and its audit, 5 makes every send respect consent and suppression, 6 feeds suppression from Resend, and 7 the docs. Together they cover all four parts of the request.
- **Feasibility.**
  - Resend's `POST /emails` takes a `headers` object for custom headers (its API reference), so `List-Unsubscribe` goes through it. That Resend passes both headers through unchanged is checked on the first real send (Verification).
  - Svix signing is Resend's documented webhook scheme.
  - The exact bounce payload field (`data.bounce.type` = `Permanent` / `Transient`) is marked ASSUMPTION. A bounce event without it is treated as permanent only if the type cannot be read and the event is `email.bounced`. Decision to confirm against one captured event.
- **Mailto.** Left out. A `mailto:` unsubscribe needs an inbox that reads requests and acts on them, which we do not have; advertising one that nobody reads would be worse than none. Gmail and Yahoo require the https one-click for bulk senders, and that is present.
- **Rules.**
  - D1: suppression and events are per merchant, matched through the message.
  - D6: no secret is kept, logged or shown; the token never reaches a log row.
  - D10: the page action checks size first.
  - CLAUDE.md "validate external data at every boundary": the token, the webhook body and the headers are all checked.
- **Risk.** A public endpoint that changes consent, a public webhook, and a migration: G6 applies. T3 failure paths are listed per unit, and the owner signs off.
- **Size.** About 1,600–2,000 changed lines without the plan and types. `process.md` asks for about 1,000 per PR, so this ships as two PRs off `main`, one after the other:
  - **PR 1:** Units 1, 2, 3, 4, 5 and the docs for them.
  - **PR 2:** Unit 6 and its docs.
  
  The coordinator's 5-PR cap decides when each opens.
- **Answered 20 Oct 2026** (coordinator, for the owner): (a) store the customer last ordered at, else the first active store, no new column; (b) keep the deployment-wide `CRM_EMAIL_REPLY_TO`; (c) yes; (d) yes. One PR with the webhook included (the bundle limit allows ~2,000 lines), commits per unit. Migration `0092`, ADR-076. The decisions as first asked:
  1. **Footer address and contact.** There is no merchant-level address or contact email. Options:
     - (a) the address and phone of the store the customer last ordered at, else the merchant's first active store;
     - (b) a new merchant setting, "Alamat & kontak untuk email", in Studio, which needs a column and a Studio field.
  2. **Reply-To.** (a) Keep the deployment's `CRM_EMAIL_REPLY_TO`; (b) per merchant, which needs a setting.
  3. **Hard bounce suppresses transactional email too.** Proposed yes, because mail to a dead address only harms the sender reputation. A complaint stops marketing only.
  4. **A complaint also withdraws marketing consent.** Proposed yes.

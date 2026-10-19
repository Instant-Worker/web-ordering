# Daily summary: a locked number lifts its lock by sending AKTIFKAN RINGKASAN (#330)

## Problem

After the first confirmation and three resends go unanswered, ADR-054 locks a number out of the daily summary for good (PM decision, 18 Oct 2026). The only way out is the recipient. The owner shares a wa.me link to the merchant's WhatsApp sender number with the text `AKTIFKAN RINGKASAN`, and a message with that keyword from that number counts as consent. Nothing in the repo reads inbound WhatsApp messages, so the Studio button stays hidden (`ACTIVATION_BY_REPLY = false`) and the lock has no exit. When this is done, the owner sees "Bagikan link aktivasi" on a locked number once the webhook is configured. The recipient sends the keyword and starts receiving summaries.

## Research

- The lock is `isLocked(r)`: not active, no resend left (`src/server/owner-summary/activation.ts:24`). The state comes from `phoneConsents`/`phoneResendState`, which count `sent` confirmations since the number last answered (`src/server/owner-summary/settings.ts:139-163`). That function is module-private today.
- The button is gated by the constant `ACTIVATION_BY_REPLY` (`activation.ts:20`). The page reads it at `src/app/admin/(app)/m/[merchant]/ringkasan-harian/page.tsx` (`const activation = ACTIVATION_BY_REPLY ? activationLink() : null`).
- `answerConsent` (`settings.ts:424`) sets `status`, `answered_at` and clears `consent_token_hash`. Open PR #343 also makes it fail the recipient's queued consent rows. To avoid a conflict with #343, this change does not touch `answerConsent`: the reply path writes its own update.
- Qontak is configured once per deployment from env (`src/server/crm/providers/qontak.ts:55-70`: `QONTAK_ACCESS_TOKEN`, `QONTAK_CHANNEL_INTEGRATION_ID`). `whatsAppProvider(env)` picks `qontak` unless `CRM_WHATSAPP_PROVIDER=meta` (`src/server/crm/providers/index.ts:12`). So one WhatsApp number serves every merchant on a deployment, and a phone can be locked at two merchants at once.
- The repo has one webhook: Midtrans (`src/app/api/payments/midtrans/notification/route.ts`, `src/server/payments/midtrans/notify.ts`). It applies a per-address rate limit before reading the body, a size cap, authentication before anything is stored, a redacted payload in `webhook_events`, and idempotency on a unique key. `webhook_events.integration_id` is NOT NULL and references `integrations` (`db/migrations/0001_initial_schema.sql:884`). Qontak has no `integrations` row, so inbound WhatsApp needs its own table.
- **Qontak's inbound webhook is not documented anywhere I could reach** (docs.qontak.com has no public webhook page; a web search found nothing). Its payload shape and its authentication are therefore assumptions (D7). Nothing in the code below claims otherwise.
- Existing tests: `tests/owner-summary.test.ts` (the limits, the lock, `activationLink`), `tests/owner-summary-actions.test.ts`, `tests/crm-providers.test.ts` (Qontak outbound).

## Principles that apply

- `data-security.md`:
  - D1: every merchant-owned query scopes by `merchant_id`. Matching by phone reads across merchants on purpose; it finds the row first and then writes with its `merchant_id`.
  - D2: the migration is forward-only (0070, assigned by the coordinator).
  - D5: idempotent per provider message id.
  - D6: the webhook secret lives in env, is never logged and is never stored.
  - D7: Qontak details are assumptions.
  - D8: the raw event is kept with secrets redacted.
- `code.md`:
  - C1: the payload is `unknown` until parsed.
  - C3: errors are reported.
  - C4: the route stays thin, and `handleQontakInbound` lives in `src/server`.
  - C6: each assumption is named.
- `testing.md`:
  - T1 and T4: each new test is seen failing.
  - T3: failure paths are tested: bad secret, replay, wrong channel, not locked, ambiguous, malformed body.
  - T6: a real database.

## Units

1. **Migration 0070 and the event store.**
   - `db/migrations/0070_whatsapp_inbound_events.sql` adds `whatsapp_inbound_events`: provider, provider message id (unique per provider), sender phone, redacted payload, outcome, matched merchant and recipient, and received time.
   - `npm run db:types`.
   - Test: `tests/db-migrations.test.ts` stays green.
2. **The Qontak inbound adapter.**
   - `src/server/crm/providers/qontak-inbound.ts` exports:
     - `qontakWebhookSecret(env)`;
     - `verifyQontakWebhookToken(env, token)`, a constant-time comparison;
     - `parseQontakInbound(body)`, which returns a provider-neutral `InboundWhatsAppMessage` `{ providerMessageId, fromPhone, text, channelId, fromCustomer }` or null;
     - `redactQontakInbound(body, keepText)`.
   - Each assumed field is named in the file's header.
   - Unit tests in `tests/qontak-inbound.test.ts`.
3. **Reply handling.**
   - `src/server/owner-summary/reply.ts` exports:
     - `isActivationKeyword(text)`, which trims, collapses spaces and ignores case;
     - `handleQontakInbound(db, { token, body }, env, now)`.
   - `handleQontakInbound` authenticates first and stores nothing on a bad or missing secret. In one transaction it inserts the event (on conflict: duplicate), finds the non-removed, non-active rows for that phone, keeps the locked ones (`phoneResendState` exported from `settings.ts`) and acts on the count:
     - exactly one: activates it and fails its queued consents;
     - none: records `not_locked`;
     - several: records `ambiguous` and activates nothing.
   - Other text records `not_keyword`, a different channel `other_channel`, and an unparseable body `unrecognised`.
   - DB tests in `tests/owner-summary-reply.test.ts`.
4. **Route and gate.**
   - `src/app/api/whatsapp/qontak/inbound/route.ts`: per-address rate limit (`whatsapp_inbound_ip`), 64 KB cap, then `handleQontakInbound`.
   - `ACTIVATION_BY_REPLY` becomes `activationByReply(env)`: true only when the provider is Qontak, Qontak is configured, `QONTAK_WEBHOOK_SECRET` is set and `QONTAK_WHATSAPP_NUMBER` is a phone number. The page uses it.
   - Test: the gate in `tests/owner-summary.test.ts`.
5. **Docs.**
   - ADR-065 (new): the inbound webhook and its assumptions.
   - ADR-054: the lock's exit now exists, behind the gate.
   - `docs/INTEGRATIONS.md`: the Qontak setup step.
   - `.env.example`: `QONTAK_WEBHOOK_SECRET`.

## Added after the PM decision of 19 Oct 2026

- **Slug in the text.** The wa.me text is `AKTIFKAN RINGKASAN <SLUG>` (`activationText`). `parseActivation` returns the slug, lowercased, or `null` for the bare keyword. In `decide`, a slug picks the locked row whose merchant slug matches, ignoring case; none is `unknown_merchant`. The bare keyword activates only when the phone is locked at one merchant; several is `ambiguous`. Test: "lets the merchant's slug in the text choose" in `tests/owner-summary-reply.test.ts`.
- **No reply message.** The Qontak adapter sends approved templates only, so the PM's optional reply ("Kodenya kurang. …") is skipped and noted in ADR-065.
- **Retention.** `pruneInboundEvents` in the CRM tick (step `inbound_retention`): events that activated nothing go after 90 days; activations lose `payload` after 90 days and go 90 days after the recipient is removed or declines. Migration 0070 (unapplied) makes `payload` nullable, adds `unknown_merchant` and indexes `received_at`. Test: "keeps raw events 90 days, and a consent record …".

## Definition of Done

- [ ] A request without the right secret is refused (401), and nothing is stored. Without `QONTAK_WEBHOOK_SECRET` the route answers 503.
- [ ] Every authenticated event is stored once per provider message id, with the secret and any non-keyword text redacted. A replay changes nothing.
- [ ] `AKTIFKAN RINGKASAN <SLUG>` (any case or spacing) picks the merchant where the number is locked; the bare keyword works when the number is locked at exactly one merchant. Either activates that row (`active`, `answered_at`, token cleared) and drops its queued confirmations.
- [ ] A number that is not locked, other text, another channel, the bare keyword from a number locked at several merchants, or a slug that matches none changes no recipient. The event records why.
- [ ] Inbound events are pruned per the retention rule in ADR-065, from the CRM tick.
- [ ] The Studio button shows only when `activationByReply(env)` is true.
- [ ] ADR-065, ADR-054, INTEGRATIONS.md and .env.example say all of this, with the Qontak details marked as assumptions.
- [ ] Each new test fails without its change.

## Verification

- `npx tsc --noEmit`, `npx eslint src tests`.
- DB suites one at a time with `--maxWorkers=1`: `owner-summary-reply`, `owner-summary`, `owner-summary-actions`, `db-migrations`, plus the unit test `qontak-inbound`.

## Rollout

- Migration 0070 is additive: a new table only, safe while the previous app version serves.
- New env vars `QONTAK_WEBHOOK_SECRET` and `QONTAK_WHATSAPP_NUMBER` (the latter is already in `.env.example`). Until both are set, the feature stays off and nothing changes.
- Manual steps after merge, owner jamalbaharun-umk:
  1. In Qontak, confirm how inbound webhooks authenticate and what an inbound text looks like.
  2. Set the webhook URL to `https://<studio host>/api/whatsapp/qontak/inbound?token=<QONTAK_WEBHOOK_SECRET>`.
  3. Send one test message.
  4. Check `crm.whatsapp_inbound` in PostHog for its outcome; if it is `unrecognised`, compare the stored event in `whatsapp_inbound_events` with the assumed fields.
  5. Only then set `QONTAK_WHATSAPP_NUMBER` so the button appears.
- Roll back by unsetting `QONTAK_WEBHOOK_SECRET`: the route answers 503 and the button hides.

## Plan review

- **Coherence:** units 1 to 4 cover every acceptance criterion of #330, and unit 5 covers the documentation one. The issue's "at a merchant whose sender number received it" cannot be checked per merchant, because the sender number is per deployment. The plan therefore activates only when exactly one merchant has the number locked and records `ambiguous` otherwise. That is a product question for the owner: whether to put a merchant code in the prefilled text.
- **Feasibility:** `phoneResendState` exists and only needs exporting. `webhook_events` cannot hold these events (`integration_id` NOT NULL), so the new table is needed.
- **Rules:** CLAUDE.md "Validate externally supplied data at every boundary" (unit 2), "Preserve raw events, redacting secrets" (units 1 and 2), "Keep unknown third-party details marked as assumptions" (units 2 and 5). The secret in the URL query is an assumption about what Qontak lets us configure; a query string can show up in proxy logs, so ADR-065 names that limit.
- **Risk:** not a money path, but it touches a migration and an unauthenticated route. Failure paths are tested (T3).
- **Not in scope:** a retention period for inbound events, which hold phone numbers. It goes into ADR-065 as a follow-up.

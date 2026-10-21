# OpenWA anti-ban guards and BERHENTI (#402, PR 1 of 3)

## Problem

Since 21 Oct 2026 every WhatsApp message goes through OpenWA (`servana-crm/04-openwa-saja.md`). OpenWA drives WhatsApp Web on an ordinary account, so bulk promos can get the number banned, and the same number carries verification codes and receipts. The owner made the guards a condition for any promo or automatic message to real guests. The PM CRM's message texts (`servana-design/pesan/teks-pesan.md`, "OpenWA saja") add the system line under every WA promo and the reply to BERHENTI. The work for #402 and #403 is split into three PRs (coordinator, 21 Oct). This first one ships the guards because receipts (#402) and Counter codes (#403) share the queue and the number with promos.

Who notices: the owner, in Studio, who sees "Terkirim 200 dari 540. Sisanya dikirim besok mulai 09.00." instead of a green "Terkirim". A guest who replies BERHENTI and gets no more promos from that merchant.

## Research

- The queue: `dispatchDueMessages` (`src/server/crm/messaging.ts:1272`) claims up to 100 due messages ordered by `send_after`, of any purpose, and sends them one after the other in the same tick. A campaign of 540 WhatsApp promos goes out in under 6 ticks with no gap. The tick runs every minute (`src/app/api/internal/crm/tick/route.ts:10`).
- Promos are `crm_messages.purpose = 'marketing'`. Birthday and lapsed automations send the promo styles (`src/server/crm/styles.ts:97`, `automationStyleKey`), so they are marketing too. First order, points expiring and tier upgrade are `transactional` (`styles.ts:118`). So "promo and promo-tone automatic messages" is exactly `channel = 'whatsapp' AND purpose = 'marketing'`.
- Verification codes do not use the queue: `identifyGuest` sends them straight through the sender (`src/server/order/loyalty.ts:189`). They already skip any queue limit.
- OpenWA answers 409 when the session is not connected (`src/server/crm/providers/openwa.ts:19`), today a plain retryable `ProviderError`.
- Inbound: `handleOpenWaInbound` (`src/server/owner-summary/reply.ts:52`) stores each signed `message.received` once in `whatsapp_inbound_events` and reads only AKTIFKAN RINGKASAN. The outcome check (`db/migrations/0070_whatsapp_inbound_events.sql:14`) lists its outcomes.
- Consent: promo consent lives in `crm_consents`; `source` already allows `'unsubscribe'` (`db/migrations/0020_crm.sql:89`). `crm_unsubscribe_log` is created by `0092`, after this PR's `0083` in file order, so `0083` cannot touch it. A BERHENTI reply writes `crm_consents` and keeps its record in `whatsapp_inbound_events` instead.
- Studio status: `campaignStatus` (`src/app/admin/(app)/m/[merchant]/crm/_lib/campaign-status.ts:22`) answers "Terkirim" (green) for a promo with 200 sent and 340 still queued.
- Content checks: `validateTemplate` (`messaging.ts:95`) checks only length and unknown variables. Main has no start-or-end-with-a-word or link check to remove; a test pins that it stays that way.
- Branch time: `stores.timezone` (default `Asia/Jakarta`, `0001_initial_schema.sql:32`). CRM may not read `stores` (ADR-018), so the crm-bridge passes the time zones in, as it does for email footers (`loadEmailSender`).
- Tests: `tests/crm-core.test.ts`, `tests/crm-quick-promo.test.ts`, `tests/guest-loyalty.test.ts` (dispatch), `tests/openwa.test.ts`, `tests/openwa-inbound.test.ts`, `tests/crm-persona-fixes.test.ts` (campaign status).

## Principles that apply

`data-security.md` D1 (each consent write scoped to its merchant; the number-wide counters hold no merchant data), D2 (forward-only `0083`, safe while the old app serves), D5 (OpenWA's idempotency key stays the queue row id; the reply's key is the inbound event id), D6 (no secret; new env vars are optional numbers), D7 (OpenWA's session events are not read yet; marked). `testing.md` T1, T3 (paused, capped, outside hours, failures, duplicates), T4. `code.md` C4, C5. `frontend.md` F1, F3 for the Studio status line.

## Units

1. **Guards as pure rules** (`src/server/crm/wa-guard.ts`): config from env with the owner's numbers as defaults, the warm-up limit, the branch-hours check, the random gap, the stop-line append, the STOP keyword parser. Test: `tests/wa-guard.test.ts`.
2. **Number state and the queue** (`db/migrations/0083_whatsapp_sender_guards.sql`, `messaging.ts`, `maintenance.ts`, crm-bridge): `crm_whatsapp_senders` keeps per-number counters. Dispatch sends receipts and account messages first and never counts them. It takes at most one WhatsApp promo per turn, when the number is not paused, is under today's limit, is past its random gap and the branch is inside 09.00–20.00. The promo leaves with the BERHENTI line. Every WhatsApp send updates the one-hour window, which pauses promos above 5% failures (from 20 sends) or on a dropped session (OpenWA 409). Test: `tests/wa-guard-dispatch.test.ts` (DB).
3. **BERHENTI** (`reply.ts`, migration outcome `promo_stopped`): BERHENTI / STOP / STOP PROMO withdraws WhatsApp promo consent at every merchant where the number has it, and answers once with "Baik, Anda tidak akan menerima promo lagi dari {{cabang}}." Test: `tests/wa-stop-reply.test.ts` (DB).
4. **Honest Studio status** (`campaign-status.ts`, messages page): "Terkirim X dari Y. Sisanya dikirim besok mulai 09.00.", "Menunggu jam kirim. Mulai besok 09.00.", and the pause sentence. Test: extended `tests/crm-persona-fixes.test.ts` cases in `tests/wa-guard.test.ts`.
5. **ADR-071** in `docs/DECISIONS.md`, `.env.example`, `docs/INTEGRATIONS.md`.

## Definition of Done

- [ ] WhatsApp promos leave at least 30–90 s apart (random), one per tick at most.
- [ ] At most 200 promos per day per number. The remainder waits, and the next day's sending starts it again with no action from the owner.
- [ ] A new number sends 30 a day in week 1 and 100 in week 2, then 200.
- [ ] Promos only go out 09.00–20.00 in the branch's time zone; receipts and account messages any time.
- [ ] Transactional WhatsApp leaves before promos and is not counted toward the limit.
- [ ] Promos pause for every merchant on the number above 5% failures in an hour or when the session drops. Nothing is lost.
- [ ] BERHENTI, STOP and STOP PROMO withdraw promo consent and get one reply. A duplicate delivery does not reply twice.
- [ ] Every WhatsApp promo ends with "Balas BERHENTI kalau tidak mau terima promo lagi." Transactional messages and email never get it.
- [ ] Studio never says "Terkirim" while promos of the campaign are queued.
- [ ] A template ending with a variable or a link, or containing a link, is accepted.

## Verification

`npx vitest run tests/wa-guard.test.ts tests/wa-guard-dispatch.test.ts tests/wa-stop-reply.test.ts` and the CRM DB suites against a throwaway PostgreSQL 16; `npm run lint`; `npx tsc --noEmit`; the full `npm test` with `TEST_DATABASE_URL`.

## Rollout

Migration `0083` adds one table and widens a check, so it is safe while the old app serves. New optional env vars (defaults are the owner's numbers): `WA_PROMO_DAILY_LIMIT`, `WA_PROMO_WARMUP`, `WA_PROMO_GAP_SECONDS`, `WA_PROMO_HOURS`. Roll back by reverting. The table stays, unread.

## Plan review

- Coherence: units 1–4 cover guards 1–6, 8 and 10 of `04-openwa-saja.md`. Guard 7 (consent, 7-day cap) already exists in `enqueueMessage`; guard 9 (name in every promo) is the existing `{{nama}}` in every promo style.
- Feasibility: the minute tick bounds the gap from below, so a 30–90 s gap becomes one promo per tick at most, and the real gap is 60–120 s. That is still about 600 promos in the 11-hour window, above the 200 cap.
- Rules: no payment or ESB path. Consent changes are scoped per merchant. The cross-merchant phone lookup for BERHENTI is the same one ADR-065 allows for AKTIFKAN RINGKASAN, because one number serves every merchant.
- PM CRM additions (21 Oct), applied after the PR opened: after a pause, promos restart only once OpenWA says the session is connected (`GET /api/sessions/{id}`, `status: "ready"`); a second pause on the same Jakarta day stops promos until the next day, with the PM's sentence in Studio. Tests: `tests/openwa.test.ts` (the probe), `tests/wa-guard-dispatch.test.ts` (both cases), `tests/wa-guard.test.ts` (the sentence).
- Risk, decided here and named in ADR-071: a failed send counts toward the day's limit (it may have reached WhatsApp). A pause lasts 60 minutes, then promos try again and pause again if the trouble remains. The session's own `session.status` webhook events are not read yet.

# Pesan otomatis bisa lewat email (#540)

## Problem

#540's checklist item "Pesan otomatis bisa diatur ke email". Today every Pesan otomatis switch sends on WhatsApp only: a new switch is always made on WhatsApp (`src/server/crm/automation-switches.ts:69`), and `fire()` sends on the template's channel. A guest who has only a confirmed email with promo consent gets no birthday greeting and no win-back. The owner notices when each switch in Studio › Kirim pesan › Pesan otomatis offers a channel and guests without WhatsApp get the email.

PM CRM rules (final): email only to a confirmed address with email promo consent (`email_unconfirmed`); a promo-toned automation (win-back) is held by the 7-day promo cap across channels; the birthday greeting stays exempt; send hours 09.00–20.00 in the branch's time; the subject passes `outgoingPromoSubject`; receipts and account messages are not promos; one automatic message per occasion for a guest with both WhatsApp and email, WhatsApp first, email only when WhatsApp fails or has no consent. Respect the email pause (#678). The new default applies to new merchants only.

## Research

- `fire()` (`src/server/crm/messaging.ts`, before this change at line 1353) takes the automation's one template and queues on its channel under `auto:<automation>:<customer>:<key>`; the earning gate and the `no_sender` gate are WhatsApp-only in effect.
- `enqueueMessage` checks a confirmed address and consent only for `purpose = 'marketing'`; the account styles (`auto.first_order.*`, `auto.points_expiring.*`, `auto.tier_upgraded.*`) are `transactional` (`styles.ts:176`), so by email they would skip both.
- The dispatcher applies send hours, the subject rule, the unsubscribe footer and the pause to `channel = 'email' AND purpose = 'marketing'` only (`dispatchDueMessages`, `email-pause.ts`).
- `ensureStyleTemplate(key, "email")` already makes a style's email row (#539), so a style automation has its email text.
- Tests: `tests/crm-automation-switch.test.ts`, `tests/crm-earning-gate.test.ts`, `tests/crm-email-promo.test.ts`, `tests/crm-email-pause.test.ts`.

## Principles that apply

`CLAUDE.md` (merchant scoping, idempotency keys, validate at the boundary, new defaults for new merchants only), `docs/CONTENT_STANDARDS.md` for the Studio words, `process.md` risky path Data (migration).

## Units

1. **Data**: migration 0105 adds `crm_automations.send_by` (existing rows `whatsapp`, or `email` where the text is an email template) and `crm_automation_defaults`, one `whatsapp` row per merchant that exists when it runs.
2. **Sending**: `fire()` sends by `send_by`; "WhatsApp, lalu email" falls back under `<key>:email` only when WhatsApp cannot reach the guest; the dispatcher queues the email when the WhatsApp message fails for good or loses consent (`queueEmailAfterWhatsApp`). Every automatic email follows the email promo rules (`needsPromoConsent`), including the pause.
3. **Studio**: "Kirim lewat" chips on each switch (`AutomationSwitches.tsx`, `setAutomationSendByAction`).
4. **Tests and docs**: `tests/crm-automation-email.test.ts`, ADR-084, ROADMAP.

## Definition of Done

- [x] The owner picks WhatsApp, Email or "WhatsApp, lalu email" per switch in one tap.
- [x] One message per occasion; WhatsApp first, email only when WhatsApp cannot reach the guest or fails.
- [x] No email without a confirmed address and email promo consent.
- [x] The win-back is held by the cap across channels; birthday exempt; account emails not counted.
- [x] Send hours, subject rule and pause hold for automatic emails.
- [x] Default "WhatsApp, lalu email" for new merchants only.

## Verification

`npx tsc --noEmit`, `npx eslint` on the touched files, `npx vitest run --maxWorkers=2` with a private PostgreSQL (`TEST_DATABASE_URL`).

## Rollout

Migration 0105 runs on start (ADR-031) and is additive. No env var. Roll back by reverting the PR through a new PR; the column and table stay and the previous code ignores them.

## Plan review

Checked against the PM rules above. Found while building: an email held for no address must not close the occasion, or a merchant whose WhatsApp connects later would never send it; the fallback key is therefore ignored while its row is suppressed.

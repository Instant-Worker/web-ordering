# WhatsApp through OpenWA only (owner decision, 2026-10-21)

## Problem

The owner decided on 2026-10-21: "Kita tidak akan pakai qontak atau yg lainya, kita hanya akan pakai openwa jadi hapus saja integrasi / code untuk qontak selain openwa". WhatsApp goes only through OpenWA (ADR-073). The Qontak and Meta WhatsApp Cloud adapters, the Qontak inbound webhook, and everything that exists only for them (provider switch, approved-template ids, delivery-status polling) are removed. Email (Resend) is untouched. Studio users stop seeing "belum disetujui" on message styles; the platform admin loses the "Penyiapan WhatsApp" page.

## Research

- `src/server/crm/providers/index.ts` picked Qontak, Meta or OpenWA from `CRM_WHATSAPP_PROVIDER`; `whatsAppNeedsTemplate()` was true for Qontak and Meta only.
- `readyStyleKeys(..., mode === "live" && whatsAppProvider() === "qontak")` in the CRM `_lib` and action files limited message styles to those with a Qontak template id; with OpenWA every style was already ready.
- The platform page `platform/merchants/[slug]/whatsapp` and `src/server/platform/whatsapp.ts` existed only to enter Qontak template ids (`setProviderTemplate` in `src/server/crm/styles.ts`).
- `syncDeliveryStatuses` (`src/server/crm/messaging.ts`) polled only senders with `checkStatus`; only `QontakWhatsAppSender` had one. OpenWA reports delivery by webhook, which is not built.
- The owner summary (`src/server/owner-summary/job.ts`, `preview.ts`) waited for `OWNER_SUMMARY_*_TEMPLATE` only when the provider needed templates.
- `OpenWA` inbound reused `InboundWhatsAppMessage` and the redactor from `qontak-inbound.ts`.
- Tests: `tests/crm-providers.test.ts`, `tests/qontak-inbound*.test.ts`, `tests/owner-summary-reply.test.ts` (Qontak webhook), `tests/crm-styles.test.ts`, `tests/guest-loyalty.test.ts` (Qontak queue and polling), `tests/openwa*.test.ts`.

## Principles that apply

`code.md` (no dead code, comments match the code), `testing.md` (keep the behaviour tests, port them to OpenWA), `data-security.md` (redaction of inbound bodies kept), `CLAUDE.md` documentation discipline (ADR amendments before the change, no migration edits).

## Units

1. **Remove the adapters and the switch**: delete `qontak.ts`, `whatsapp-cloud.ts`, `qontak-inbound.ts`, the Qontak route; add `whatsapp-inbound.ts` (type and `redactWhatsAppInbound`); `providers/index.ts` OpenWA only; drop `providerTemplateName`/`providerVariables`/`variables` from `OutgoingMessage` and `Template`, and the status polling.
2. **Studio and platform**: every style ready while WhatsApp can send; remove the template-id page, action, link and CSS; drop the Qontak-only hints on the messages page.
3. **Owner summary**: no template env, text sent as rendered; `activationByReply` from OpenWA settings, secret and `WHATSAPP_SENDER_NUMBER`.
4. **Tests and docs**: port the Qontak webhook and queue tests to OpenWA; `.env.example`, `INTEGRATIONS.md`, `TELEMETRY.md`, ADR amendments.

## Definition of Done

- [ ] Outside `db/migrations` and `docs/plans`, only the ADR bodies and their amendments in `docs/DECISIONS.md` mention Qontak, Meta's Cloud API or `CRM_WHATSAPP_PROVIDER`.
- [ ] No migration added or edited; the unused columns and the `'qontak'` CHECK value stay.
- [ ] Lint, typecheck, the full suite against PostgreSQL and the build pass.

## Verification

`npm run lint`, `npm run typecheck`, `TEST_DATABASE_URL=… npx vitest run`, `npm run build`.

## Rollout

- Production WhatsApp is live only with `OPENWA_BASE_URL`, `OPENWA_API_KEY` and `OPENWA_SESSION_ID`. A deployment still on Qontak credentials goes to "off" (messages wait in the queue) until those are set.
- The activation link reads only `WHATSAPP_SENDER_NUMBER`; set it on Coolify if it was relying on `QONTAK_WHATSAPP_NUMBER`.
- `QONTAK_*`, `WHATSAPP_CLOUD_*`, `CRM_WHATSAPP_PROVIDER`, `CRM_WHATSAPP_OTP_TEMPLATE` and `OWNER_SUMMARY_*_TEMPLATE` are no longer read and can be removed from Coolify.
- Telemetry: `crm.tick_completed` loses `status_checked` and `status_updated`; `crm.whatsapp_inbound` loses `provider`.
- Roll back by reverting the PR; no data changes.

## Plan review

Checked against `CLAUDE.md`: no migration touched, old ADR bodies left as written with dated amendments, no customer-facing copy named Qontak. Finding: removing the per-style "belum disetujui" state changes the CRM UI types; the server actions keep their "WhatsApp belum tersambung" check, so nothing can be sent while WhatsApp is off.

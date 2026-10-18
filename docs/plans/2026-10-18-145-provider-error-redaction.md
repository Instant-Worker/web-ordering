# #145 leftovers: provider error redaction and the 0025 rollback note

Refs #145. Two findings from the Hermes review of the CRM guest-loyalty work.

## 1. Provider `error.message` stored unredacted

The adapters (`qontak.ts`, `whatsapp-cloud.ts`, `resend-email.ts`) built `ProviderError` messages from transport errors and provider answers. `providerLog` scrubbed the log, but the message itself went unscrubbed into `crm_messages.error` (`src/server/crm/messaging.ts`) and `crm_phone_otps.error` (`identifyGuest`).

- Tests first, in `tests/crm-providers.test.ts`: each adapter's network error and refusal echo the access token, API key or code; `error.message` must hold `[redacted]` and no secret. All four failed before the fix.
- Fix: export `scrubSecrets` from `src/server/crm/providers/http.ts` and pass every message built from outside text through it, with the same `secrets` list as the log. Qontak's delivery-failure reason from the status check gets the same treatment.

## 2. Rollback note for migration 0025

A tree without `db/migrations/0025_guest_crm.sql` does not boot (ADR-031). ADR-035 gets a **Rollback** paragraph: revert in a new commit on `main` and keep the migration files; going back to the old image needs a manual database change, so roll forward.

## Out of scope

Midtrans error messages (`src/server/payments/midtrans/adapter.ts`) are not touched: payments are off-limits for this work.

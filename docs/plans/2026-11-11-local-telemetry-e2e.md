# End-to-end telemetry coverage (local request)

## Problem

The request asks for coverage of onboarding, errors, feature use, payment abandonment, active users, API and query latency, retention, background jobs, and uptime across Servana Order, Studio, Counter, CRM, and POS. `docs/TELEMETRY.md` documents an existing PostHog/Sentry foundation, but the requested health and performance coverage needs explicit evidence and clear operating steps.

## Research

- `src/lib/telemetry/events.ts` already types Order checkout/payment, Studio signup/actions, Counter commands/screens, CRM/POS jobs, and payment verification events.
- `src/instrumentation-client.ts` and `src/instrumentation.ts` initialize PostHog/Sentry; `onRequestError` reports unhandled server errors.
- `src/app/api/internal/{crm,pos,payments}/tick/route.ts` tracks CRM/POS job summaries; payment expiry only tracks when disabled.
- `src/server/onboarding/service.ts` creates the merchant/store/channel defaults; setup progress exposes stores, dish count and table count.
- Existing tests in `tests/telemetry.test.ts`, `tests/payments-tick.test.ts`, `tests/pos-tick-route.test.ts`, and `tests/crm-*` cover the telemetry and job paths.
- The project has two web services in this repository (Order and Studio), a Counter Android/WebView client, and CRM/POS server modules. No confirmed PostHog project identifier or uptime-monitoring provider configuration was supplied.

## Principles that apply

- `docs/principles/process.md`: plan changes spanning Order, Studio and Counter.
- `docs/principles/code.md` C1-C5: typed catalogue, no swallowed errors, thin handlers, focused changes.
- `docs/principles/testing.md` T1-T3: add regression coverage and exercise failed job/payment paths.
- `docs/principles/data-security.md` D3-D8: preserve payment state authority, idempotency, privacy, and secrets.
- `CLAUDE.md`: preserve merchant isolation and provider boundaries.

## Units

1. Audit current event paths for each requested metric and document existing versus missing coverage.
2. Add typed, privacy-safe events for genuine missing application signals, with focused tests.
3. Document which metrics are derived from existing events and which require PostHog project or external monitor setup.

## Definition of Done

- [ ] The requested coverage is mapped across Order, Studio, Counter, CRM and POS.
- [ ] Added events are typed, scrubbed, and sent at the authoritative server/browser point.
- [ ] Tests check event delivery and ensure payment/security rules remain intact.
- [ ] Operations steps clearly identify missing project/provider configuration.

## Verification

- Run focused telemetry and affected service tests, then `npm run lint`, `npm run typecheck`, and `npm run check` if feasible.
- Review PostHog events for privacy and merchant/store attribution.

## Rollout

No schema migration is intended. Existing `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST` configure event delivery. Uptime checks and PostHog-side alerts require the target project and monitor destination to be confirmed.

## Plan review

One review pass: narrowed the work to instrumentation gaps and documented the provider/project dependency. Existing payment events and Sentry capture must be retained; no new client assertion may mark an order paid.

# Code

What TypeScript has to look like to pass the Build stage. `CLAUDE.md` holds the stack defaults (App Router, strict mode, Kysely); this file does not repeat them.

**C1. Strict types, no `any`.** `strict: true` stays on. Use `unknown` and narrow, or validate at a trust boundary (request bodies, webhooks, ESB and Midtrans payloads, env vars).
Why: `any` switches off the checks that catch money and state bugs.
Enforced by: `tsconfig.json`; ESLint `@typescript-eslint/no-explicit-any` as an error.

**C2. Lint is the gate, not a suggestion.** `npm run lint` passes with no new warnings. An `eslint-disable` comment names the rule and says why on the same line (`// eslint-disable-next-line @next/next/no-img-element -- merchant logo is a user upload`).
Why: an unexplained disable hides the one case the rule was written for.
Enforced by: CI (`npm run lint`); the reason is review only.

**C3. Errors are handled, never swallowed.** A caught error is handled, reported or rethrown. Server errors reach Sentry through `onRequestError` (`docs/TELEMETRY.md`); product events go through `trackServer()` with the catalogue in `src/lib/telemetry/events.ts`. No raw prompts, customer names, phone numbers or payment details in logs or events.
Why: a swallowed error in the payment or ESB path becomes a lost order nobody sees.
Enforced by: `src/lib/telemetry/scrub.ts` for events; review for the rest.

**C4. Thin handlers.** A route handler or server action parses and validates input, checks access, and calls a function in `src/server/*`. Business rules and queries live in `src/server`, not in the handler or the component.
Why: the rule is then tested once and reused by Order, Studio and Counter.
Enforced by: review only.

**C5. One thing per function, focused files.** Build for the issue, not for a future one. Reuse an existing helper before writing a new one; search `src/server` and `src/lib` first.
Why: speculative abstractions are the code most often deleted later.
Enforced by: review only.

**C6. Comments explain why.** Not what the code does. A deliberate shortcut says so and names its limit (for example "ESB endpoint is an assumption until the OMS docs arrive").
Why: the reader can see what; only the writer knows why.
Enforced by: review only.

**C7. Names follow the glossary.** `merchant`, `store`, `channel`, `dish`, `customizationGroup`, `customizationOption` (`docs/GLOSSARY.md`, ADR-009).
Enforced by: review only.

## Formatting

There is no formatter in the repo yet. Until one lands (tracked as a follow-up issue), match the surrounding file and do not reformat lines you did not change.

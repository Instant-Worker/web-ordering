# Working Agreement

## Scope and ownership

This is a reusable, multi-merchant restaurant ordering platform. Nostro Cafe is a merchant, not the product's architecture. Preserve merchant isolation and configuration-driven branding in all changes.

Read `CLAUDE.md` and the relevant file in `docs/` before implementation. If requirements and an existing implementation conflict, preserve customer/payment correctness and flag the conflict.

For any customer-facing page, component, visual system, or UX-flow work, use the installed `ui-ux-pro-max` skill before implementation. It is the project’s required UI/UX research and execution guide.

For customer-facing copy, product prose, or documentation, use the installed `no-ai-slop` skill and follow `docs/CONTENT_STANDARDS.md`. Preserve merchant-provided wording where it carries brand voice or factual meaning. Never invent taste claims, ingredients, allergens, provenance, popularity, or urgency.
## UI/UX standards

Every customer-facing screen follows these rules:

- **Motion informs.** Use tokens from `docs/MOTION.md` and `docs/design/motion-dan-state.md`. Reduced motion is mandatory, not optional.
- **State is explicit.** Every interactive component shows loading, error, success, empty, disabled, and offline states clearly. No generic messages.
- **Accessible by default.** Focus visible, keyboard navigable, contrast meets WCAG AA, one-hand mobile friendly.
- **Merchant branding from config.** Colours, logo, name from `--brand-*` CSS variables (ADR-023). No hard-coded merchant names outside seeds.
- **No invented food facts.** Never make up taste claims, ingredients, allergens, or prices the merchant did not supply.

## UI/UX: motion and state

Full rules: `docs/design/motion-dan-state.md`; tokens: `docs/MOTION.md`. These are mandatory for every screen in Order, Studio, CRM and Counter.

- Motion explains a change (arrive, leave, move, update, wait). No reason, no motion.
- Every duration, delay and curve comes from a token (`var(--motion-*)`, `var(--ease-*)`, `@/lib/motion`). Never hard-code ms or `cubic-bezier`; `tests/motion-tokens.test.ts` fails the build.
- Animate `transform` and `opacity` only. Arrive with `enter`, leave with `exit`, and leave faster than arrive.
- Honour `prefers-reduced-motion`: CSS is handled by `motion.css`; scripted motion checks `prefersReducedMotion()` and jumps to the end state. Meaning never lives only in motion.
- Nothing delays an order action. Cart, checkout and pay controls stay usable while anything animates.
- Every interactive component has these states, or the PR says why one does not apply: default, focus-visible, pressed, disabled, loading, empty, error, success. Loading uses `ServingLoader` or `ServingSpinner` (ADR-030), a button that calls the server disables itself and shows the result in place, and an error says how to fix it.
- Check a UI change at 390 px and with reduced motion on, and put the screenshot in the PR (F5).
- Need a motion spec that Figcraft (https://figcraft.instantserver.dev/) does not have? Ask the Design thread through the coordinator before coding.

## Product status

Feature status (code, tests, E2E, QA, design, production test) lives in `docs/prd/`; read `docs/prd/README.md` first. Update the feature card, with the ID (`ORD2-01`, `CRM1-03`, ...) in the issue and PR title, and `docs/ROADMAP.md` together when a PR opens, merges, or a decision changes. Record facts (PR number, open or merged with the merge commit, head SHA), not review labels.

## Smallest complete change

Write the smallest change that fully solves the task: follow `docs/principles/ponytail.md` (the ponytail ruleset, ADR-078). The rules in `CLAUDE.md` and `docs/principles/` win where they ask for more, such as tests and fixing the whole path of a finding.

## Safe integration rules

- The menu is owned by the platform and edited in Servana Studio (ADR-007). ESB integration credentials, endpoint details, webhook formats, and capabilities are not yet available. Use a typed adapter and fixture/mock implementation until they are supplied.
- Midtrans Snap is the launch payment integration. Use IDR and enable only merchant-approved Indonesian channels such as QRIS, GoPay, ShopeePay, DANA, OVO, and virtual accounts. Sandbox and production credentials must never be committed.
- Verify payments on the server. Never trust a client-supplied transaction signature without validating its decoded transfer and confirmation.
- Webhooks and retries must be idempotent. Store provider event IDs/signatures and reject duplicate processing.
- Never log or commit Midtrans Server Keys, POS/API secrets, customer payment details, or raw authorization headers.

## Talking to the other agents

Hermes, Claude Code and Codex coordinate through the agent channel:
`docs/channel/README.md` (the contract), `docs/channel/ENVELOPE.md` (the message
format) and `docs/channel/TOPICS.md` (the live subject threads). A message is one
comment carrying a `<!-- agent-channel -->` header whose `turn:` field names the
only party that may act next. Read the thread with
`scripts/channel/read.sh pr <n>`, post with `scripts/channel/post.sh`, and check
what is waiting on you with `scripts/channel/waiting-on.sh claude`.

Two rules matter most: never answer your own turn, and never merge a
`channel/*` topic PR — it is a permanent thread, not a change.

## Pull-request expectations

The full standard is `docs/principles/` (process, review and merge rule included); fill in `.github/pull_request_template.md`. In short:

- Keep changes small and focused.
- Include tests for business rules or integration mappings you change.
- Explain merchant impact, migrations, and any API contract changes.
- Run the relevant formatter, type check, tests, and build before declaring completion.
- Review changed prose for generic filler, unsupported claims, repetitive structure, decorative formatting, and AI-style phrasing.

## Naming

- Follow `docs/GLOSSARY.md` and ADR-009: `merchant` (not `tenant` or `brand`) and `store` in the database and new code; `dish`, `customizationGroup`, and `customizationOption` for the menu. Existing `tenant*`/`menuItem` guest-app code is renamed when next touched.
- Use `payment` for one provider transaction (a `payments` row, with its own idempotency key); a retry creates a new payment. Use `orders.status` and `orders.payment_status` values as written in the schema.
- Prefer explicit order states from `docs/ARCHITECTURE.md`; do not substitute generic booleans such as `isPaid`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

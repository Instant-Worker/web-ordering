# Frontend and copy

Applies to Servana Order, Studio, Counter and the marketing site. `CLAUDE.md` ("Quality bar") holds the product rules; this file points to them and adds how they are checked.

**F1. Use the design skills.** `ui-ux-pro-max` before any customer-facing UI work; `no-ai-slop` and `docs/CONTENT_STANDARDS.md` for copy and docs.
Enforced by: review only.

**F2. Merchant branding comes from configuration.** Colours, logo, name and font come from the `--brand-*` CSS variables set in Studio (ADR-023). No hard-coded merchant, and no `nostro` outside seeds and demos.
Enforced by: review only.

**F3. Accessible by default.** Every control has an accessible name, works by keyboard, shows focus, and meets contrast. One-hand mobile first.
Enforced by: review; Playwright where a journey has an e2e test.

**F4. Motion informs and respects reduced motion.** Use the motion tokens (`docs/MOTION.md`) and the food-themed loaders (ADR-030). Every interactive component has its loading, error, success, empty and disabled states (`docs/design/motion-dan-state.md`).
Enforced by: review only.

**F5. Show it.** A UI change carries before and after screenshots at phone width in the PR.
Why: evidence over assertion (G3).
Enforced by: the PR template's Verification section.

**F6. Never invent food facts.** No taste claims, ingredients, allergens, availability or prices that the merchant did not supply.
Enforced by: review only.

**F7. A new modal or select uses the shared primitive.** Use `src/components/ui/Dialog.tsx` (Radix, ADR-118) for a modal; a hand-written focus loop is not added. Style it with your own classes, `--brand-*` and the motion tokens. Existing modals move over when their screen is touched.
Enforced by: review only.

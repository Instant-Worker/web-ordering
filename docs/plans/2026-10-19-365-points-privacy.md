# A number without a WhatsApp code only collects points (#365)

## Problem

With verification switched off in Studio, anyone who types a phone number in the guest loyalty sheet sees that number's points, tier, vouchers and rewards. The PM's rule of 19 Oct 2026: without a code, a guest only attaches the number to collect points and reads "Poin akan masuk ke nomor ini"; the account shows only after WhatsApp verification; the Studio switch only decides whether collecting points needs a code too. Enforced on the server, with no difference in shape or work that tells whether the number has an account.

## Research

- `src/server/order/loyalty.ts` `loyaltyView`: with the switch off, an unverified session got `guestLoyalty(...)` with only `firstName` removed. Every guest loyalty route returns this view: `src/app/order/[tenantSlug]/loyalty/route.ts` (GET), `identify/route.ts`, `verify/route.ts`, `rewards/route.ts`. No other file outside CRM calls `guestLoyalty`.
- `redeemGuestReward` already refuses an unverified session (`requireSession`, ADR-064) before `memberIdForPhone`.
- `src/server/order/place.ts` `voucherContext`: an unverified session could use a shared code when the switch was off. `checkVoucher` (`src/server/crm/vouchers.ts`) checks a shared code against the member's tier (`tier`) and earlier uses (`per_customer`, "Anda sudah memakai voucher ini"), so the quote told a typed number's tier and history.
- `identifyGuest` with the switch off only inserts a session; it looks nothing up.
- Member-only promos by phone (`src/server/promotions/runtime.ts`) are decided at placement for any typed phone (ADR-044): promotions, not the CRM account. Out of scope.
- UI: `src/components/ordering/LoyaltySheet.tsx` `LoyaltySummary` drew the balance for an unverified session. Studio switch text in `src/app/admin/(app)/m/[merchant]/crm/program/page.tsx`.
- Tests: `tests/guest-loyalty.test.ts` (DB), `tests/loyalty-summary.test.ts` (DOM).

## Principles that apply

`data-security.md` D1 (merchant scope unchanged), D9 (no migration of saved settings); `testing.md` (test first); `CLAUDE.md` copy rules (`no-ai-slop`, plain Indonesian).

## Units

1. **Tests first**: DB tests that an unverified number gets no account from each endpoint, the same answers for a member and a stranger, and no CRM member queries; a verified number gets balance, tier and vouchers. DOM tests for the guest copy. A source guard that only `loyaltyView` uses `guestLoyalty`.
2. **Server**: `loyaltyView` returns `member: null` for an unverified session before any lookup; `voucherContext` refuses any voucher for an unverified session.
3. **UI and copy**: the sheet's unverified view, the phone-step button, the Studio switch label and help.
4. **Docs**: ADR-067, pointers in ADR-035 and ADR-064.

## Definition of Done

- [ ] No guest route returns balance, tier, vouchers or rewards for an unverified session.
- [ ] Answers for a member and a stranger are equal, and the member is not looked up.
- [ ] The guest sheet shows "Poin akan masuk ke nomor ini." and nothing of the account.
- [ ] Studio switch text describes the new meaning.
- [ ] No migration.

## Verification

`npm run lint`, `npm run typecheck`, non-DB vitest locally; `tests/guest-loyalty.test.ts` in CI.

## Rollout

No migration, no env var. Takes effect on deploy. Until Qontak is configured, no guest sees a balance and no guest can use a voucher at checkout (shared codes included), since none can verify. Roll back by reverting the PR.

## Plan review

One pass: the shared-code refusal is wider than "balance, tier, vouchers, history", but a shared code's per-guest check answers history, and the rule says a typed number only collects points. Kept, and stated in the PR so the owner can revisit it.

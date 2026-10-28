# Free-coffee reward in 3 taps for a saved points programme (#558)

## Problem

A merchant that saved its points programme but has no points reward cannot add "Gratis kopi untuk 50 poin" quickly: Paket awal is offered only before a programme is saved, and the rest goes through the full Voucher form (11 taps in the 21 Oct persona re-test, target 3). The PM CRM decision: a free-item reward in points mode, at most 3 taps from Poin & hadiah, plain words, and a changed default would apply to new merchants only.

## Research

- `applyStarterPack` refuses a saved programme (`src/server/crm/starter.ts`, "Program sudah berjalan"); the card returns null once `readSavedProgram` is set (`crm/_lib/starter.ts`). The points reward it makes is `saveVoucherProgram` with `STARTER_PRESETS.points.reward` (50 poin, 30 hari).
- Points mode shows only a pointer to Voucher (`crm/program/page.tsx`, #587 item 7).
- The guest page and Counter list rewards from the same catalogue: `guestLoyalty` reads `crm_voucher_programs` with `points_cost` not null (`src/server/crm/guest.ts`), and `src/server/counter/member.ts` takes its `rewards` from it; `redeemReward` is shared. A new catalogue row therefore needs no Counter or Order change.
- Stamp mode already has "Hadiah kartu penuh" in the rules form (mode, item, Simpan: 3 taps, #405). The reward step for stamps needs nothing new.
- Tests in the area: `tests/crm-starter.test.ts` (its source guard keeps the pack files free of points words, so the new code lives in new files), `crm-vocabulary.test.ts`, `crm-core.test.ts`, `guest-loyalty.test.ts`.

## Principles that apply

`CLAUDE.md` (merchant scoping, item names from the merchant's menu only), `testing.md` T1, T2, T6; `frontend.md` F1, F3, F5; `data-security.md` D1 (every query scopes by `merchant_id`), D9 (no default changes). No migration, no risky path.

## Units

1. **Server.** `addPointsReward` and `activePointsReward` in `src/server/crm/reward.ts`: validates the dish against the merchant's menu and the points as an integer, locks per merchant, creates the Paket awal reward, returns the first reward on a repeat. `tests/crm-points-reward.test.ts` (DB).
2. **Studio.** "Tambah hadiah" card on Poin & hadiah (`_ui/PointsReward.tsx`, `_lib/reward.ts`, `reward-actions.ts`): chips of the most ordered dishes (shared `quickPickIds`), "Item lain…", points field starting at 50 with the spend it equals, one button. Telemetry `crm.points_reward_added`. Source guard in the same test file.
3. **Docs.** ADR-069 amendment, ROADMAP, TELEMETRY.

## Definition of Done

- [ ] On Poin & hadiah, a saved points programme without a reward shows the card; one tap (first chip, 50 poin), two (another chip) or three ("Item lain…", the item, the button) adds "Gratis <item>".
- [ ] The card is gone once a reward is on, and back when the only reward is switched off, past its end date, or made for one promo.
- [ ] The reward shows on the guest page and redeems with points as at Counter.
- [ ] Not shown, and refused by the server, for an unsaved programme, a stamp card, staff without `crm.write` or limited to some stores; another merchant's dish is refused.
- [ ] Tests named above exist and fail without the change.

## Verification

`npm run lint`, `npm run typecheck`, `npx vitest run tests/crm-points-reward.test.ts tests/crm-starter.test.ts tests/crm-vocabulary.test.ts tests/crm-core.test.ts tests/guest-loyalty.test.ts` against a throwaway PostgreSQL. QA smoke on the PR head (`do-not-merge`): Poin & hadiah → Tambah hadiah, reload, check Voucher and the guest "Poin saya".

## Rollout

No migration, no env var. Roll back by reverting the PR; rewards already added stay as ordinary vouchers.

## Plan review

Coherence: units map to the issue's ask. Feasibility: reuses `saveVoucherProgram`, the pack's chips and `popularDishIds`. Rules: all queries scope by `merchant_id`. Skipped: undo (the reward is edited or switched off in Voucher), a card on Hari ini or Ringkasan (the issue asks for Poin & hadiah).

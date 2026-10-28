# Pelanggan uji di Studio (#639, part 1 of #630)

## Problem

QA cannot try email promos, unsubscribe or promos on production: no screen creates a customer with an email and email consent (#630). PM CRM decided (28 Oct 2026, decision 1 on #630) on a test helper first: the Owner adds a test customer in Studio (name, phone, email, consent). It is marked as a test, left out of reports, CRM figures and exports, and receives nothing unless its number or email is on the owner's test list. The real path for guests' email (decision 2) is separate work before #605.

## Research

- Test orders already follow this shape (ADR-058): a marker on the row, a trigger that keeps it, and one predicate every consumer takes (`realOrder()`).
- Customers are `crm_customers` (migration 0020). Figures read them in `src/server/crm/reports.ts` (`crmOverview`), `month-summary.ts`, `member-report.ts` (member and points reports, both CSV exports), `customers.ts` (`listCustomers`), `segments.ts` (`segmentCondition`: counts, samples, the snapshot a campaign sends to), `audience.ts` and `holdout.ts` (promo reach and the comparison group), `suggestions.ts` (daily suggestions, counted by `promoAudience`), `vouchers.ts` (`listVoucherPrograms`) and `messaging.ts` (`campaignReport`).
- Every CRM message leaves through `dispatchDueMessages` (`messaging.ts`), which already re-checks consent and suppression just before the provider (`sendBlockedReason`). Promos (`runDueCampaigns`), automations (`fire`) and receipts (`receipts.ts`) all queue through `enqueueMessage` and are sent there. Verification codes (`guest.ts`, `counter/member.ts`) and owner summaries are sent elsewhere and go to the person who typed the number, not to a customer.
- The owner's test list exists: "Kirim tes" (#539) sends WhatsApp to the staff member's active daily-summary number (`loadOwnWhatsAppNumber`, `owner_summary_recipients`) and email to the signed-in account's address. No parallel list is needed.
- CRM code may not read account tables (ADR-019, `CrmTables`); the bridge (`src/server/crm-bridge`) reads them and hands CRM a lookup, as it does for sender names and email senders.
- `identifyCustomer` merges two profiles when a guest's phone and email belong to different customers; a test customer must not be merged with a real one.

## Principles that apply

`data-security.md` D1 (merchant scope), D2 (forward-only migration, `db:types`), D9 (no default change for existing merchants); `code.md` C4 (thin action, rules in `src/server/crm`); `testing.md` T1, T4 (a guard per path, each broken once on purpose); `frontend.md` F1 to F3; ADR-019 (CRM boundary).

## Units

1. **Marker and form.** Migration 0100 (`is_test`, keep-marker trigger), `addTestCustomer` and `listTestCustomers` (`src/server/crm/test-customers.ts`), `addTestCustomerAction` (Owner only), the "Pelanggan uji" section on Daftar pelanggan and a "Pelanggan uji" chip on the customer's page.
2. **Left out of figures.** `is_test = false` in `segmentCondition`, `listCustomers`, the member and points reports; `notTestCustomer` for orders, points and vouchers in Ringkasan, the month numbers, voucher programmes and `campaignReport`; suggestions count with `testCustomers: false`; no merge across test and real in `identifyCustomer`.
3. **Promos reach them, delivery holds them.** `runDueCampaigns` queues matching test customers with the first batch, due just ahead of it, outside the comparison group and the cap; `promoAudience` returns them apart (`tests`); campaign counts, the toast and automation counts leave them out and Studio says "Salinan uji terkirim ke N alamat uji"; `dispatchDueMessages` suppresses a test customer's message (`test_customer`, voucher voided) unless the address is on the list from `loadTestList` (bridge), passed through `runCrmMaintenance`.
4. **Docs.** ADR-079, ROADMAP, TELEMETRY (`crm.test_customer_added`).

## Definition of Done

- [x] Only the Owner can add a test customer; the form checks name, phone, email and consent at the boundary.
- [x] A phone or email a customer of the merchant already has is refused.
- [x] The marker cannot change after insert.
- [x] Test customers are in no report, CRM figure, list, export, segment, suggestion, voucher number or campaign result.
- [x] A test customer gets a message only at an address on the owner's test list, read at send; without a list, nothing.
- [x] `tests/crm-test-customers.test.ts` has a guard per path, and each was broken on purpose once and failed.

## Verification

- `npm run lint`, `npm run typecheck`, full `vitest` suite on a local PostgreSQL.
- Mutation pass: each exclusion removed in turn (segments, Ringkasan, month numbers, member report, points report, customer list, merge, delivery gate, campaign queueing, campaign result, vouchers, suggestions, promo reach, the bridge's Owner and removed filters, the taken-address check); `tests/crm-test-customers.test.ts` failed each time.

## Rollout

- Migration 0100 adds a column with a default and a trigger; safe while the previous version serves.
- No env var. No change for existing customers.
- After deploy, QA: as Owner of Kedai QA Satu, add the owner's daily-summary number as a summary recipient (agreed), add a test customer with that number and the Owner's account email with both consents, then send an email promo and try unsubscribe.
- Roll back by reverting the PR; the column stays (forward-only) and is ignored by the old code.

## Plan review

- The task brief says test customers are left out of mass campaigns; the PM decision says they receive nothing unless on the test list, and the purpose is testing campaigns. PM CRM settled it on #640: test copies are sent, the same text with no label, but never counted in Terkirim, the reach, the cap, the comparison group, the result or the reports. Studio says them apart ("Salinan uji terkirim ke N alamat uji"). They are queued with the first batch, due just ahead of it, and a WhatsApp copy keeps the number's hours, daily limit and gap.
- Hermes on #640: checkout identifies real customers only, so a guest who types a test customer's number keeps the sale and the test profile is untouched; reach reads guests and test customers in one query; a held test copy voids its voucher.
- QA on #640: the promo screen's numbers are guests only, with the test customers on their own line; an Owner limited to some stores cannot add a test customer.

-- A gateway reference is written to the ledger at most once per entry type of a payment: a safety net
-- under the code that already guards against a repeated confirmation or refund.
CREATE UNIQUE INDEX ledger_entries_once ON ledger_entries (payment_id, entry_type, ref) WHERE ref IS NOT NULL;

-- The «Panggil staf» button in the Kak Servi web chat, per branch (ROB-01, ADR-107, recommendation R1 in
-- docs/prd/kak-servi-riset-benchmark.md). Off until the merchant turns it on: staff must be ready to answer a call.
-- A branch with no row reads the same default.
ALTER TABLE robot_store_settings ADD COLUMN call_staff_enabled boolean NOT NULL DEFAULT false;

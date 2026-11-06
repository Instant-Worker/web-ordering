-- ORD2-12 / ADR-101 (owner, 2026-11-06): v2 is the only guest UI and no code reads or writes the flag any more
-- (#922). Drops the orphan column added in 0137 together with its CHECK and default. Production run waits for the
-- owner's approval card. No view, function or index uses the column (effective_store_settings never carried it).
-- Not reversible without re-adding it: the column held 'classic' for every merchant, so nothing is lost.
ALTER TABLE merchant_settings DROP COLUMN order_ui_version;

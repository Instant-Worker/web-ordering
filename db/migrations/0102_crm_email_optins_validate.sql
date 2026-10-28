-- Validates the two checks 0101 added NOT VALID (#630, ADR-080). A migration runs in one transaction,
-- so this needs its own file: VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE, so reads and writes go
-- on while it scans. Running it again changes nothing.
ALTER TABLE crm_consents VALIDATE CONSTRAINT crm_consents_source_check;
ALTER TABLE crm_unsubscribe_log VALIDATE CONSTRAINT crm_unsubscribe_log_via_check;

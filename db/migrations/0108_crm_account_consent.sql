-- "STOP SEMUA" on WhatsApp (#625): the guest turns off account messages too (receipts, points, levels),
-- not only promos. Recorded as a consent row with purpose 'account' and granted = false; there is no
-- 'granted' row, because account messages go out unless the guest stopped them. Verification codes are
-- never queued, so they are not held. The wider check is NOT VALID, as in 0101; 0109 validates it.

ALTER TABLE crm_consents DROP CONSTRAINT crm_consents_purpose_check;
ALTER TABLE crm_consents ADD CONSTRAINT crm_consents_purpose_check CHECK (purpose IN ('marketing','account')) NOT VALID;

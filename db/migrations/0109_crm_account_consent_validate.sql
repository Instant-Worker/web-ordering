-- Validates the wider purpose check from 0108 under the weaker lock VALIDATE takes.
ALTER TABLE crm_consents VALIDATE CONSTRAINT crm_consents_purpose_check;

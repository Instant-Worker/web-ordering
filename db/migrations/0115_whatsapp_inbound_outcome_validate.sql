-- Validates the wider outcome check from 0114 under the weaker lock VALIDATE takes.
ALTER TABLE whatsapp_inbound_events VALIDATE CONSTRAINT whatsapp_inbound_events_outcome_check;

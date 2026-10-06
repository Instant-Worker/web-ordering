-- A short note for guests while a store is paused or closed for the day (issue #104). Shown on Servana
-- Order as the merchant wrote it. `store_closures.reason` stays a note for staff: guests never saw it.
-- Additive: the previous app version does not read these columns.

ALTER TABLE store_settings
  ADD COLUMN pause_message text
  CONSTRAINT store_settings_pause_message_length CHECK (pause_message IS NULL OR char_length(pause_message) BETWEEN 1 AND 80);

ALTER TABLE store_closures
  ADD COLUMN guest_message text
  CONSTRAINT store_closures_guest_message_length CHECK (guest_message IS NULL OR char_length(guest_message) BETWEEN 1 AND 80);

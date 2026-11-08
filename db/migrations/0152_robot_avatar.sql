-- Kak Servi avatar (ROB-01, ADR-107): the picture a merchant sets in the Karakter tab. Empty means the built-in avatar.
-- `avatar_key` is the object storage key, kept so a replaced or removed picture can be deleted.
ALTER TABLE robot_settings
  ADD COLUMN avatar_url text,
  ADD COLUMN avatar_key text,
  ADD CONSTRAINT robot_settings_avatar_pair CHECK ((avatar_url IS NULL) = (avatar_key IS NULL));

-- The reason an admin gives for a risky platform setting (the kill switches, #1541). Older rows have none.
ALTER TABLE platform_settings_history ADD COLUMN reason text;

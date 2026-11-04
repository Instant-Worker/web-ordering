-- #745 part d2: a manager's reading of a guest's redeem code at the till is written with the till as its source, not as "system".
ALTER TABLE settings_audit_log DROP CONSTRAINT settings_audit_log_changed_via_check;
ALTER TABLE settings_audit_log ADD CONSTRAINT settings_audit_log_changed_via_check CHECK (changed_via IN ('web_admin', 'console', 'system', 'counter'));

-- The gateway health read (health.ts) looks up gateway.error rows in audit_log and the latest attempt of a
-- provider config. Both scanned the merchant's whole history; these indexes keep it to the recent rows.
CREATE INDEX audit_log_merchant_action_object ON audit_log (merchant_id, action, object_id, created_at);
CREATE INDEX attempts_merchant_config_created ON attempts (merchant_id, provider_config_id, created_at);

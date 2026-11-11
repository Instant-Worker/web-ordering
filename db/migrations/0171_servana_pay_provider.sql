-- Servana Pay as a payment provider (PAY-08, issue #1237). A merchant uses it when it has an active
-- `servana_pay` integration (no secret: this server reaches Pay with its own client from the
-- environment). Reference data only; no merchant is switched over by this migration.
INSERT INTO integration_providers (code, category, name, capabilities) VALUES
  ('servana_pay', 'payment', 'Servana Pay', '{}')
ON CONFLICT (code) DO NOTHING;

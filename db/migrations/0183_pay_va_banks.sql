-- Singapay, behind Servana Pay, makes virtual accounts at 12 banks (PAY-13, #1426). The first five exist since 0002; these are the rest.
INSERT INTO payment_methods (code, type, display_name, is_active) VALUES
  ('va_maybank', 'va', 'Maybank Virtual Account', true),
  ('va_cimb', 'va', 'CIMB Niaga Virtual Account', true),
  ('va_bsi', 'va', 'BSI Virtual Account', true),
  ('va_muamalat', 'va', 'Muamalat Virtual Account', true),
  ('va_bnc', 'va', 'BNC Virtual Account', true),
  ('va_ocbc', 'va', 'OCBC Virtual Account', true),
  ('va_danamon', 'va', 'Danamon Virtual Account', true)
ON CONFLICT (code) DO NOTHING;

-- Servana Studio payment and charge configuration (ADR-019).
-- One rounding row per merchant and per store; Studio replaces it rather than adding a second one.
DELETE FROM merchant_rounding a
USING merchant_rounding b
WHERE a.ctid < b.ctid
  AND a.merchant_id = b.merchant_id
  AND a.store_id IS NOT DISTINCT FROM b.store_id;

CREATE UNIQUE INDEX merchant_rounding_uq ON merchant_rounding
  (merchant_id, coalesce(store_id, '00000000-0000-0000-0000-000000000000'));

-- A fee percent above 100 or a negative fee is never valid.
ALTER TABLE merchant_payment_methods
  ADD CONSTRAINT merchant_payment_methods_fee_range CHECK (fee_percent BETWEEN 0 AND 100 AND fee_fixed >= 0);

ALTER TABLE store_payment_methods
  ADD CONSTRAINT store_payment_methods_amount_range CHECK (
    (min_amount IS NULL OR min_amount >= 0)
    AND (max_amount IS NULL OR max_amount >= 0)
    AND (min_amount IS NULL OR max_amount IS NULL OR min_amount <= max_amount)
  );

ALTER TABLE charge_rules
  ADD CONSTRAINT charge_rules_amount_range CHECK (
    (rate IS NULL OR rate BETWEEN 0 AND 100) AND (fixed_amount IS NULL OR fixed_amount >= 0)
  );

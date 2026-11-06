-- Servana Order UI refactor, part a (ORD2-12): which guest UI a merchant sees. 'classic' is the UI every
-- merchant has today, so the default changes nothing; 'v2' is set per merchant by a platform admin once the
-- refactor parts are ready. Merchant-wide only (no store override), so one guest session never mixes two UIs.
-- effective_store_settings is left alone: the guest layout reads this column from merchant_settings.
ALTER TABLE merchant_settings
  ADD COLUMN order_ui_version text NOT NULL DEFAULT 'classic' CHECK (order_ui_version IN ('classic','v2'));

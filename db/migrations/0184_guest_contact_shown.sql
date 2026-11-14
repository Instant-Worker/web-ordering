-- Name and phone number at the guest's checkout can be hidden (ORD2-20): with "Wajib isi nama" and
-- "Wajib isi nomor HP" that makes three states, Sembunyikan (hidden), Opsional (shown) and Wajib (shown and required).
-- A merchant default and a store override: null on the store follows the merchant. Every existing store keeps
-- asking for both, as before. Read in code with the other newer settings, not through effective_store_settings (ADR-050).
ALTER TABLE merchant_settings
  ADD COLUMN show_name  boolean NOT NULL DEFAULT true,
  ADD COLUMN show_phone boolean NOT NULL DEFAULT true;

ALTER TABLE store_settings
  ADD COLUMN show_name  boolean,
  ADD COLUMN show_phone boolean;

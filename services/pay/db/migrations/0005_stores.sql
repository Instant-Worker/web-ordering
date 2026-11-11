-- Pay did not know which stores a merchant has, so any store_id on a payment was accepted. A store is now
-- registered under its merchant, and a payment may only name one of them (null = no store).
CREATE TABLE stores (
  store_id    uuid PRIMARY KEY,
  merchant_id uuid NOT NULL REFERENCES merchants,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stores_merchant ON stores (merchant_id);

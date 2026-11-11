-- Some gateways (Singapay) look a charge up by their own transaction id, not by our reference.
ALTER TABLE attempts ADD COLUMN provider_txn_id text;

-- Shift anomalies (ADR-053): the store, the cashier, the person who labelled the shift and the person
-- who changed a threshold must belong to the row's merchant. 0043 referenced them by id alone; these
-- composite keys (stores and memberships are UNIQUE (merchant_id, id), 0001) replace those references.
-- Both tables are new and small, so the constraints are checked straight away.
-- Additive for the previous app version: it writes the same rows.

ALTER TABLE shift_anomalies
  DROP CONSTRAINT shift_anomalies_store_id_fkey,
  DROP CONSTRAINT shift_anomalies_cashier_id_fkey,
  DROP CONSTRAINT shift_anomalies_labeled_by_fkey,
  ADD CONSTRAINT shift_anomalies_store_fk FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id),
  ADD CONSTRAINT shift_anomalies_cashier_fk FOREIGN KEY (merchant_id, cashier_id) REFERENCES memberships (merchant_id, id),
  ADD CONSTRAINT shift_anomalies_labeled_by_fk FOREIGN KEY (merchant_id, labeled_by) REFERENCES memberships (merchant_id, id);

ALTER TABLE shift_anomaly_threshold_changes
  DROP CONSTRAINT shift_anomaly_threshold_changes_changed_by_fkey,
  ADD CONSTRAINT shift_anomaly_threshold_changes_changed_by_fk FOREIGN KEY (merchant_id, changed_by) REFERENCES memberships (merchant_id, id);

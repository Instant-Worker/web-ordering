-- The Kak Servi test tab (ROB-04, ADR-107): messages a merchant tries on the real reader are counted apart from the
-- guest quota and capped per merchant per day (Asia/Jakarta), so testing never spends what guests use.
CREATE TABLE robot_test_runs (
  merchant_id uuid    NOT NULL REFERENCES merchants(id),
  day         date    NOT NULL,
  used        integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (merchant_id, day)
);

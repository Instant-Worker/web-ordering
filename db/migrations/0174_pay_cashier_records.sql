-- PAY-09d (issue #1288): cash and EDC taken at Counter are recorded in Servana Pay for merchants on it.
-- Counter writes one row here in the same transaction as the payment (a transactional outbox), and a
-- scheduled job sends it to Pay (create a `cashier` payment, then confirm it), retrying while Pay cannot
-- be reached. `skipped`: the payment no longer kept any money when the job came to it (voided or refunded at the
-- till first), so nothing was sent. The payment itself never waits for Pay, so the till works offline and when Pay is down.
CREATE TABLE pay_cashier_records (
  payment_id uuid PRIMARY KEY REFERENCES payments(id) ON DELETE CASCADE,
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  amount bigint NOT NULL CHECK (amount > 0),
  confirmed_by text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed', 'skipped')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz
);
CREATE INDEX pay_cashier_records_due ON pay_cashier_records (next_attempt_at) WHERE status = 'pending';

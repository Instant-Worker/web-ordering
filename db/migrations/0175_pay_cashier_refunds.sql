-- PAY-09e (issue #1290): a cash or EDC payment already recorded in Servana Pay can still be voided or refunded at the till.
-- `sent_amount` is what Pay was told the payment held; `pay_refunded` is how much of it Pay has been told went back.
-- The job refunds the difference between what the payment no longer keeps and `pay_refunded` (Pay holds a cashier refund as
-- `pending_manual`, so staff there see the same money to return). Rows marked done by PAY-09d took their full amount.
ALTER TABLE pay_cashier_records
  ADD COLUMN sent_amount bigint,
  ADD COLUMN pay_refunded bigint NOT NULL DEFAULT 0 CHECK (pay_refunded >= 0),
  ADD COLUMN refund_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN refund_next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN refund_error text;
UPDATE pay_cashier_records SET sent_amount = amount WHERE status = 'done';
CREATE INDEX pay_cashier_records_refund_due ON pay_cashier_records (refund_next_attempt_at) WHERE status = 'done';

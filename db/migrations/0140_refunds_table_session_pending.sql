-- The guest's order page sums pending refunds flagged against a table bill (#488): refunds with no order, by session.
CREATE INDEX IF NOT EXISTS refunds_bill_pending ON refunds (table_session_id) WHERE order_id IS NULL AND status = 'pending';

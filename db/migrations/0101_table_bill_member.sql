-- #611 (ADR-080): Counter's Pelanggan panel on a table bill.
-- The number the cashier found, or the guest proved, for a whole bill. When the bill is paid in full it
-- is copied to every order on the bill with no number of its own (settle in src/server/counter/payments.ts).
ALTER TABLE table_sessions
  ADD COLUMN customer_phone text,
  ADD COLUMN customer_phone_origin text
    CONSTRAINT table_sessions_customer_phone_origin_check CHECK (customer_phone_origin IN ('cashier', 'counter_proven')),
  ADD CONSTRAINT table_sessions_customer_phone_origin_set CHECK ((customer_phone IS NULL) = (customer_phone_origin IS NULL));

-- A proof is for one order or one bill.
ALTER TABLE counter_member_proofs
  ALTER COLUMN order_id DROP NOT NULL,
  ADD COLUMN table_session_id uuid REFERENCES table_sessions(id) ON DELETE CASCADE,
  ADD CONSTRAINT counter_member_proofs_one_target CHECK (num_nonnulls(order_id, table_session_id) = 1);
CREATE INDEX counter_member_proofs_bill ON counter_member_proofs (table_session_id, expires_at DESC) WHERE table_session_id IS NOT NULL;

-- The bill an order was paid on (orders.table_session_id), as CRM knows it: the orders of one bill and
-- one customer earn once, on their summed spend (one stamp per payment). No foreign key: CRM reads
-- ordering only through the bridge (ADR-018).
ALTER TABLE crm_orders ADD COLUMN bill_ref uuid;
CREATE INDEX crm_orders_bill ON crm_orders (merchant_id, bill_ref, customer_id) WHERE bill_ref IS NOT NULL;

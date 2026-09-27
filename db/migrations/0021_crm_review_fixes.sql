-- CRM review fixes.
--
-- 1. crm_segment_members carries merchant_id, and its keys point at the segment and the customer of
--    that same merchant, like every other CRM table. A snapshot row can no longer put another
--    merchant's customer in a segment.
-- 2. An index for "customers who ordered at one of these stores", which is how CRM limits staff who
--    manage only some stores (ADR-019).

ALTER TABLE crm_segment_members ADD COLUMN merchant_id uuid;

UPDATE crm_segment_members m
SET merchant_id = s.merchant_id
FROM crm_segments s
WHERE s.id = m.segment_id;

-- Snapshot rows are rebuilt on every refresh, so a row whose customer belongs to another merchant
-- is dropped rather than repaired.
DELETE FROM crm_segment_members m
USING crm_customers c
WHERE c.id = m.customer_id
  AND c.merchant_id <> m.merchant_id;

ALTER TABLE crm_segment_members ALTER COLUMN merchant_id SET NOT NULL;

-- crm_segments and crm_customers already have UNIQUE (merchant_id, id) from 0020.
ALTER TABLE crm_segment_members DROP CONSTRAINT crm_segment_members_segment_id_fkey;
ALTER TABLE crm_segment_members DROP CONSTRAINT crm_segment_members_customer_id_fkey;
ALTER TABLE crm_segment_members
  ADD CONSTRAINT crm_segment_members_segment_fkey
    FOREIGN KEY (merchant_id, segment_id) REFERENCES crm_segments(merchant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT crm_segment_members_customer_fkey
    FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id);

CREATE INDEX crm_segment_members_customer ON crm_segment_members (merchant_id, customer_id);

CREATE INDEX crm_orders_store_customer ON crm_orders (merchant_id, store_id, customer_id) WHERE customer_id IS NOT NULL;

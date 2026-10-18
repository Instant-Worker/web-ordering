-- Test orders (#159, ADR-058). The owner tries the guest page with a test pass from Studio; the
-- order it places is a real row (Counter shows it, marked UJI) that every consumer leaves out: reports,
-- the day close, shift totals, CRM and points, stock and the POS push. It never takes a payment, its
-- marker cannot be changed after insert, and it is deleted when its time is up.

ALTER TABLE orders
  ADD COLUMN is_test boolean NOT NULL DEFAULT false,
  ADD COLUMN test_expires_at timestamptz,
  ADD CONSTRAINT orders_test_expiry CHECK (is_test = (test_expires_at IS NOT NULL));

CREATE INDEX orders_test_expiry_idx ON orders (test_expires_at) WHERE is_test;

-- A pass is what makes a guest order a test order: created by staff in Studio for one store, valid
-- for a day. Only its hash is kept; the token itself travels once, in the link Studio opens.
CREATE TABLE test_order_passes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  store_id    uuid NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  created_by  uuid REFERENCES memberships(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores (merchant_id, id) ON DELETE CASCADE,
  CHECK (expires_at > created_at)
);
CREATE INDEX test_order_passes_merchant ON test_order_passes (merchant_id, expires_at);

-- A real order never becomes a test order (that would hide a sale), and a test order never becomes real.
CREATE FUNCTION orders_keep_test_marker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_test IS DISTINCT FROM OLD.is_test THEN
    RAISE EXCEPTION 'orders.is_test cannot change after insert' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_keep_test_marker BEFORE UPDATE OF is_test ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_keep_test_marker();

-- No money moves on a test order: a payment for one is refused here too, whatever the code above does.
CREATE FUNCTION payments_refuse_test_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.order_id IS NOT NULL AND EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND is_test) THEN
    RAISE EXCEPTION 'order % is a test order and takes no payment', NEW.order_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_refuse_test_order BEFORE INSERT OR UPDATE OF order_id ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_refuse_test_order();

-- CRM hears nothing about a test order, so it earns no points and makes no member.
CREATE OR REPLACE FUNCTION crm_enqueue_order_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_order uuid; v_merchant uuid;
BEGIN
  IF TG_TABLE_NAME = 'refunds' THEN
    v_order := NEW.order_id;
    IF v_order IS NULL THEN RETURN NEW; END IF;
    SELECT merchant_id INTO v_merchant FROM orders WHERE id = v_order AND NOT is_test;
    IF v_merchant IS NULL THEN RETURN NEW; END IF;
  ELSE
    IF NEW.is_test THEN RETURN NEW; END IF;
    v_order := NEW.id;
    v_merchant := NEW.merchant_id;
  END IF;
  INSERT INTO event_outbox (merchant_id, payload)
  VALUES (v_merchant, jsonb_build_object('type', 'order.changed', 'order_id', v_order));
  RETURN NEW;
END $$;

-- The day close leaves test orders out too. That is not done here: 0058 (#235) owns close_business_day
-- and reads `is_test` when the column exists, so this migration must not replace the function (a
-- replacement applied after 0058 would drop its EDC rows and cash refunds; tests/db-migrations.test.ts).

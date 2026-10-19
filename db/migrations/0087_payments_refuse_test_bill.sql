-- A test order takes no payment (ADR-058). 0048 refused a payment row naming a test order through
-- `order_id`; a table bill is paid through `table_session_id`, with no order id, so a bill holding a
-- test order still took money and counted in the shift's cash (#512, review 5578884754 of #499).
-- The same function now refuses both. 0048 is applied and stays as it is.
CREATE OR REPLACE FUNCTION payments_refuse_test_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.order_id IS NOT NULL AND EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND is_test) THEN
    RAISE EXCEPTION 'order % is a test order and takes no payment', NEW.order_id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.table_session_id IS NOT NULL AND EXISTS (SELECT 1 FROM orders WHERE table_session_id = NEW.table_session_id AND is_test) THEN
    RAISE EXCEPTION 'table session % holds a test order and takes no payment', NEW.table_session_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER payments_refuse_test_order ON payments;
CREATE TRIGGER payments_refuse_test_order BEFORE INSERT OR UPDATE OF order_id, table_session_id ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_refuse_test_order();

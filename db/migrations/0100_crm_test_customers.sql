-- Test customers (#630 part 1, ADR-079). The owner adds one in Studio so QA can try email promos,
-- unsubscribe and promos on production without a real guest. A test customer is an ordinary
-- crm_customers row with is_test = true that every CRM figure, segment and export leaves out, and that
-- is written to only at an address on the owner's test list (checked in the app, at queue and at send).

ALTER TABLE crm_customers ADD COLUMN is_test boolean NOT NULL DEFAULT false;

CREATE INDEX crm_customers_test ON crm_customers (merchant_id) WHERE is_test;

-- A real customer never becomes a test one (that would hide them from reports), and a test one never
-- becomes real (that would put QA's addresses into real promos).
CREATE FUNCTION crm_customers_keep_test_marker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_test IS DISTINCT FROM OLD.is_test THEN
    RAISE EXCEPTION 'crm_customers.is_test cannot change after insert' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER crm_customers_keep_test_marker BEFORE UPDATE OF is_test ON crm_customers
  FOR EACH ROW EXECUTE FUNCTION crm_customers_keep_test_marker();

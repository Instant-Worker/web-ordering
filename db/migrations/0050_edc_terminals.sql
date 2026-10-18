-- EDC terminals per store, and totals per terminal in the shift report and the day close (ADR-055, #154).
-- A store lists the standalone EDC machines it has (one per bank, usually); the cashier picks the
-- machine with the approval code, so each machine's settlement slip can be matched against Servana.
-- Additive: the version still serving ignores the new table and column. close_business_day() is not
-- defined here: 0058 owns it and writes the terminal rows once daily_closing_edc_terminals exists.

CREATE TABLE store_edc_terminals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  store_id    uuid NOT NULL REFERENCES stores(id),
  bank        text NOT NULL CHECK (char_length(btrim(bank)) BETWEEN 1 AND 40),
  name        text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, id)
);
-- Two active machines in one store may not share a name: the cashier tells them apart by it.
CREATE UNIQUE INDEX store_edc_terminals_active_name_uq ON store_edc_terminals (store_id, lower(btrim(name))) WHERE is_active;
CREATE INDEX store_edc_terminals_merchant ON store_edc_terminals (merchant_id, store_id);

-- The machine a card payment went through. Null for cash, gateway payments, and card payments from
-- before this migration or from a store without terminals.
ALTER TABLE payments ADD COLUMN edc_terminal_id uuid REFERENCES store_edc_terminals(id);
CREATE INDEX payments_edc_terminal ON payments (edc_terminal_id) WHERE edc_terminal_id IS NOT NULL;
-- The last four digits of the card, when the cashier types them (optional), to find a payment on the
-- machine's slip. Never more than four digits: no card number is stored.
ALTER TABLE payments ADD COLUMN card_last4 text CHECK (card_last4 ~ '^[0-9]{4}$');

-- Card payments of the day per terminal, frozen with the rest of the closing. A card payment without a
-- terminal is one row with edc_terminal_id NULL ("tanpa terminal").
CREATE TABLE daily_closing_edc_terminals (
  closing_id      uuid NOT NULL REFERENCES daily_closings(id),
  edc_terminal_id uuid REFERENCES store_edc_terminals(id),
  bank            text,
  terminal_name   text,
  payment_count   int    NOT NULL,
  amount          bigint NOT NULL,
  refund_amount   bigint NOT NULL
);
CREATE UNIQUE INDEX daily_closing_edc_terminals_uq ON daily_closing_edc_terminals (closing_id, coalesce(edc_terminal_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE TRIGGER daily_closing_edc_terminals_immutable BEFORE UPDATE OR DELETE ON daily_closing_edc_terminals
  FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();

-- Counter hears when the methods or EDC machines it may take change, so a method switched on in Studio
-- reaches the till without a reload (live topic "config", ADR-027). Older live servers drop the topic.
CREATE TRIGGER store_edc_terminals_counter_event
  AFTER INSERT OR UPDATE ON store_edc_terminals
  FOR EACH ROW EXECUTE FUNCTION notify_counter_event('config');
CREATE TRIGGER store_payment_methods_counter_event
  AFTER INSERT OR UPDATE OR DELETE ON store_payment_methods
  FOR EACH ROW EXECUTE FUNCTION notify_counter_event('config');

-- merchant_payment_methods has no store: every store of the merchant is told.
CREATE FUNCTION notify_merchant_counter_config() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  FOR s IN SELECT id FROM stores WHERE merchant_id = coalesce(NEW.merchant_id, OLD.merchant_id) LOOP
    PERFORM pg_notify('counter_events', json_build_object('storeId', s.id, 'topic', 'config')::text);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER merchant_payment_methods_counter_event
  AFTER INSERT OR UPDATE OR DELETE ON merchant_payment_methods
  FOR EACH ROW EXECUTE FUNCTION notify_merchant_counter_config();

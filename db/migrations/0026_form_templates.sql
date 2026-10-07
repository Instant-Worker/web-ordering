-- Order forms and custom order modes (ADR-038, issue #97).
--
-- A form template is a merchant's list of questions for the guest (room number, bed number). Its fields
-- are a JSON array checked by src/lib/ordering/forms.ts. A template is attached to a store's built-in
-- channel, or to an order mode: a store's own way of ordering ("Room Service") on top of a base channel,
-- whose prices, availability and payment timing it shares. Orders keep the base channel and a snapshot
-- of the answers (label and value), so editing or deleting a template never rewrites an order.
--
-- Additive only: the previous app version ignores the new tables and columns.

CREATE TABLE form_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  fields      jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'array' AND jsonb_array_length(fields) > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, id)
);
CREATE UNIQUE INDEX form_templates_name ON form_templates (merchant_id, lower(name));

-- store_channels has no merchant_id; the service checks the template belongs to the store's merchant.
ALTER TABLE store_channels ADD COLUMN form_template_id uuid REFERENCES form_templates(id);

CREATE TABLE store_order_modes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id      uuid NOT NULL,
  store_id         uuid NOT NULL,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  base_channel     text NOT NULL REFERENCES channels(code) CHECK (base_channel IN ('dine_in','takeaway')),
  form_template_id uuid NOT NULL,
  is_enabled       boolean NOT NULL DEFAULT true,
  sort_order       int NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id),
  FOREIGN KEY (merchant_id, form_template_id) REFERENCES form_templates(merchant_id, id)
);
CREATE UNIQUE INDEX store_order_modes_name ON store_order_modes (store_id, lower(name));

ALTER TABLE orders
  ADD COLUMN order_mode_id   uuid REFERENCES store_order_modes(id) ON DELETE SET NULL,
  ADD COLUMN order_mode_name text,
  ADD COLUMN form_answers    jsonb CHECK (form_answers IS NULL OR jsonb_typeof(form_answers) = 'array');

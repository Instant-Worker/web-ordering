-- Guest feedback after an order (ADR-041): one rating per order, given from the guest's status link,
-- and the merchant's switch and public review link. Additive only: the version still serving never
-- reads these tables.

CREATE TABLE order_feedback (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants(id),
  store_id        uuid NOT NULL,
  order_id        uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  rating          smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment         text CHECK (comment IS NULL OR char_length(comment) BETWEEN 1 AND 500),
  -- How the guest asked to be reached about a low rating; kept only when the guest gave it.
  contact_channel text CHECK (contact_channel IN ('whatsapp', 'email')),
  contact_value   text CHECK (contact_value IS NULL OR char_length(contact_value) BETWEEN 1 AND 254),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, store_id) REFERENCES stores(merchant_id, id),
  CHECK ((contact_channel IS NULL) = (contact_value IS NULL)),
  -- HIGH_RATING in src/server/feedback/feedback.ts is the source of truth for this rule (contact only
  -- below it). This check mirrors HIGH_RATING = 4; changing HIGH_RATING needs a new migration for it.
  CHECK (contact_channel IS NULL OR rating <= 3)
);
CREATE INDEX order_feedback_merchant_created ON order_feedback (merchant_id, created_at DESC);
CREATE INDEX order_feedback_store_created ON order_feedback (store_id, created_at DESC);

-- No row means the defaults: feedback on, no public review link.
CREATE TABLE merchant_feedback_settings (
  merchant_id       uuid PRIMARY KEY REFERENCES merchants(id),
  is_enabled        boolean NOT NULL DEFAULT true,
  public_review_url text CHECK (public_review_url IS NULL OR (public_review_url ~ '^https://[^\s]+$' AND char_length(public_review_url) <= 500)),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

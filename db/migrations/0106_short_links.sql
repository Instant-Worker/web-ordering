-- Short links in WhatsApp receipts (#690, ADR-085). A struk's link was the full status page
-- (/order/<slug>/status/<uuid>) or the token page (/order/<slug>/struk/<token>); it is now
-- /order/<slug>/s/<code>, which redirects to that same page. The code is 12 random base62 characters.
-- One code per target: an order's status page (receipt_id null), or one receipt row's token page, so a
-- message built again carries the same link. The rows go with their order (test-order sweep, cascade).
-- Additive: the previous app version ignores the table, and the old links keep working unchanged.

CREATE TABLE short_links (
  code        text        PRIMARY KEY CHECK (code ~ '^[A-Za-z0-9]{12}$'),
  merchant_id uuid        NOT NULL REFERENCES merchants(id),
  store_id    uuid        NOT NULL REFERENCES stores(id),
  order_id    uuid        NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  receipt_id  uuid        REFERENCES order_receipts(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX short_links_status_page ON short_links (order_id) WHERE receipt_id IS NULL;
CREATE UNIQUE INDEX short_links_receipt ON short_links (receipt_id) WHERE receipt_id IS NOT NULL;
CREATE INDEX short_links_merchant_order ON short_links (merchant_id, order_id);

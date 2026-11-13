-- PAY-10a (issue #1274): which payment channels a store offers guests, and in what order. A channel
-- is a way to pay as a guest sees it (QRIS, Bayar di kasir, ...), not a gateway method. A store with
-- no rows here offers every channel that is available, in catalog order.
CREATE TABLE store_pay_channels (
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('qris', 'pay_at_counter', 'virtual_account', 'ewallet', 'card')),
  is_enabled boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  PRIMARY KEY (store_id, channel)
);

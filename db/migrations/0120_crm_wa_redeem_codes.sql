-- TUKAR and LANJUT over WhatsApp (#745 part d1, ADR-091).
--
-- 1. The open question of a sender gets the three kinds of the redeem flow: the merchant to redeem at,
--    the reward to pick, and the LANJUT that confirms. The table is tiny and short-lived (10 minutes), so the
--    CHECK is replaced in place.
-- 2. A redeem code: made by LANJUT, shown at the cashier (part d2), and the only thing that spends points. Creating it
--    takes no points; using it does, with the balance read again then. One live code per guest per merchant:
--    a new one cancels the old in the same transaction, and the partial unique index says so.
--    The code is never written to whatsapp_inbound_events or any log; it exists here and in the reply.
ALTER TABLE whatsapp_chat_states DROP CONSTRAINT whatsapp_chat_states_kind_check;
ALTER TABLE whatsapp_chat_states ADD CONSTRAINT whatsapp_chat_states_kind_check
  CHECK (kind IN ('pick_merchant_points', 'pick_merchant_vouchers', 'pick_merchant_redeem', 'pick_reward', 'confirm_redeem', 'redeem_warned'));

CREATE TABLE crm_wa_redeem_codes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid NOT NULL REFERENCES merchants(id),
  customer_id   uuid NOT NULL,
  program_id    uuid NOT NULL,
  -- The branch whose rewards the guest was shown; the till (part d2) checks the code against it.
  store_id      uuid REFERENCES stores(id),
  channel_id    uuid REFERENCES whatsapp_channels(id),
  -- 8 characters without 0, 1, I, O.
  code          text NOT NULL CHECK (code ~ '^[A-HJ-NP-Z2-9]{8}$'),
  -- A copy for display; what is taken is read again when the code is used.
  points_cost   integer NOT NULL CHECK (points_cost > 0),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  used_order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  cancelled_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (used_at IS NULL OR cancelled_at IS NULL),
  FOREIGN KEY (merchant_id, customer_id) REFERENCES crm_customers(merchant_id, id),
  FOREIGN KEY (merchant_id, program_id) REFERENCES crm_voucher_programs(merchant_id, id),
  UNIQUE (merchant_id, code)
);
CREATE UNIQUE INDEX crm_wa_redeem_codes_one_live ON crm_wa_redeem_codes (merchant_id, customer_id) WHERE used_at IS NULL AND cancelled_at IS NULL;

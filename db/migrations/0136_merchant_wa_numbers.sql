-- A merchant's own WhatsApp number (ADR-090 part e1, ORD2-08, R-WA-13 to R-WA-16). One row per merchant:
-- no row, or mode 'shared', means the merchant sends through the shared Servana number. The seven statuses
-- are the ones Studio shows. The row holds no secret: the OpenWA session lives in whatsapp_channels
-- (session_id) and is linked by channel_id once part e2 creates it; Studio never reads that column.

CREATE TABLE merchant_wa_numbers (
  merchant_id       uuid PRIMARY KEY REFERENCES merchants(id),
  mode              text NOT NULL DEFAULT 'shared' CHECK (mode IN ('shared', 'own')),
  status            text NOT NULL DEFAULT 'not_requested'
                    CHECK (status IN ('not_requested', 'requested', 'session_created', 'awaiting_scan', 'active', 'disconnected', 'blocked')),
  -- E.164, as the merchant typed it after normalising.
  phone             text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  channel_id        uuid REFERENCES whatsapp_channels(id),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- The shared mode is exactly the status "not requested"; any other status is the merchant's own number and has one.
  CONSTRAINT merchant_wa_numbers_mode_status CHECK ((mode = 'shared') = (status = 'not_requested')),
  CONSTRAINT merchant_wa_numbers_phone_present CHECK ((phone IS NULL) = (status = 'not_requested'))
);

-- One number, one merchant (R-WA-16): a taken number is refused at the database too, so two parallel saves cannot both win.
CREATE UNIQUE INDEX merchant_wa_numbers_phone_uq ON merchant_wa_numbers (phone) WHERE phone IS NOT NULL;

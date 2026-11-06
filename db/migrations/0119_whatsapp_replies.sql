-- WhatsApp keyword replies (ADR-091, #745 part c).
--
-- 1. whatsapp_chat_states: the one open question per (channel, sender), such as the numbered list of
--    merchants a POIN or VOUCHER from the shared number offers (the kind says which one it was). It keeps only opaque ids (no name, balance or
--    code) and lives 10 minutes; the CRM tick deletes the rows after that.
-- 2. crm_programs.wa_replies_on: the merchant's switch "Balas pesan tamu di WhatsApp". Off for every
--    merchant that exists when this migration runs (PM CRM, 3 Nov), on for a merchant made after it.
--    A merchant that never turned CRM on has no row yet and CRM makes it at its first order, so the rows
--    that exist are not enough: a trigger sets the switch on insert from the merchant's own created_at,
--    against the moment this migration ran. A row is not made up front, because `ensureProgram` gives a
--    new row its levels and its business type's mode only when it makes the row itself.

CREATE TABLE whatsapp_chat_states (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES whatsapp_channels(id),
  -- E.164 of the sender, as resolved from the message.
  peer       text NOT NULL CHECK (peer ~ '^\+[1-9][0-9]{7,14}$'),
  kind       text NOT NULL CHECK (kind IN ('pick_merchant_points', 'pick_merchant_vouchers')),
  -- Opaque ids only (merchant ids), in the order the guest was shown them.
  options    jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 1 AND 9),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One open question per sender: a new keyword replaces the old question.
  UNIQUE (channel_id, peer)
);
CREATE INDEX whatsapp_chat_states_expires ON whatsapp_chat_states (expires_at);

ALTER TABLE crm_programs ADD COLUMN wa_replies_on boolean NOT NULL DEFAULT false;
ALTER TABLE crm_programs ALTER COLUMN wa_replies_on SET DEFAULT true;

-- The moment this migration runs is written into the function: a merchant created before it is old.
DO $migrate$
BEGIN
  EXECUTE format($fn$
    CREATE FUNCTION crm_programs_wa_replies_default() RETURNS trigger LANGUAGE plpgsql AS $body$
    BEGIN
      NEW.wa_replies_on := coalesce((SELECT m.created_at >= %L::timestamptz FROM merchants m WHERE m.id = NEW.merchant_id), true);
      RETURN NEW;
    END
    $body$
  $fn$, clock_timestamp());
END
$migrate$;
CREATE TRIGGER crm_programs_wa_replies_default BEFORE INSERT ON crm_programs
  FOR EACH ROW EXECUTE FUNCTION crm_programs_wa_replies_default();

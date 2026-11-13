-- Monthly service invoices from Servana to a merchant (ADM-05, ADR-114): commission on online payments (ADR-113).
-- A draft is a snapshot of the month's figures and can be made again until it is issued; an issued invoice is fixed.
-- Money is integer rupiah. No tax is claimed here: tax and invoice rules wait for the accountant (owner, 11 Nov 2026).
CREATE TABLE platform_invoices (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid        NOT NULL REFERENCES merchants(id),
  period        date        NOT NULL CHECK (period = date_trunc('month', period)::date),
  gross         bigint      NOT NULL CHECK (gross >= 0),
  refunds       bigint      NOT NULL CHECK (refunds >= 0),
  base          bigint      NOT NULL, -- gross minus refunds; no CHECK on purpose, a draft needs gross > 0 (the code) but a day can net below zero
  commission    bigint      NOT NULL CHECK (commission >= 0),
  status        text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'paid', 'void')),
  created_by    uuid        NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  issued_at     timestamptz,
  paid_at       timestamptz,
  voided_at     timestamptz
);
-- One live invoice per merchant and month; a voided one frees the month for a new draft.
CREATE UNIQUE INDEX platform_invoices_live ON platform_invoices (merchant_id, period) WHERE status <> 'void';

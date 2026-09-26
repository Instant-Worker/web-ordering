-- Servana Counter printer drivers (ADR-022).

-- Each printer names the SDK the Android shell drives it with. escpos covers the generic thermal
-- printers (Xprinter, Rongta, Gprinter, Panda…) over Bluetooth, LAN or USB; sunmi and imin are the
-- printers built into those devices; epson and star use the vendors' own SDKs.
ALTER TABLE printers ADD COLUMN driver text NOT NULL DEFAULT 'escpos'
  CHECK (driver IN ('escpos','sunmi','epson','star','imin'));
UPDATE printers SET driver = 'sunmi' WHERE connection = 'sunmi_builtin';

ALTER TABLE printers DROP CONSTRAINT printers_connection_check;
ALTER TABLE printers ADD CONSTRAINT printers_connection_check
  CHECK (connection IN ('bluetooth','lan','usb','sunmi_builtin','imin_builtin'));

-- A built-in connection belongs to its own driver, and built-in drivers use nothing else.
ALTER TABLE printers ADD CONSTRAINT printers_driver_connection_check CHECK (
  CASE driver
    WHEN 'sunmi' THEN connection = 'sunmi_builtin'
    WHEN 'imin'  THEN connection = 'imin_builtin'
    ELSE connection IN ('bluetooth','lan','usb')
  END
);

-- The cash drawer is wired to a receipt printer and opens when it prints a cash receipt.
ALTER TABLE printers ADD COLUMN opens_drawer boolean NOT NULL DEFAULT false;

-- A print job is claimed by one device at a time, so two devices never print the same job, and a job
-- whose outcome the device cannot know (the printer took the data but never confirmed) waits for a
-- person instead of printing twice:
--   queued → printing (claimed, with a lease) → printed | failed (nothing printed; may retry) | uncertain
--   uncertain → printed | queued again as a reprint | cancelled, decided by the cashier
-- A lease that runs out while printing makes the job uncertain.
ALTER TABLE print_jobs DROP CONSTRAINT print_jobs_status_check;
ALTER TABLE print_jobs ADD CONSTRAINT print_jobs_status_check
  CHECK (status IN ('queued','printing','printed','failed','uncertain','cancelled'));
ALTER TABLE print_jobs
  ADD COLUMN attempts          int NOT NULL DEFAULT 0,
  ADD COLUMN claimed_by_device uuid REFERENCES ordering_devices(id),
  ADD COLUMN claimed_at        timestamptz,
  ADD COLUMN claim_expires_at  timestamptz,
  ADD COLUMN error_code        text,
  ADD COLUMN resolved_by       uuid REFERENCES memberships(id),
  ADD COLUMN resolved_at       timestamptz,
  ADD COLUMN resolution        text CHECK (resolution IN ('printed','reprint','cancel'));

DROP INDEX print_jobs_store_queued;
CREATE INDEX print_jobs_store_open ON print_jobs (store_id, created_at)
  WHERE status IN ('queued','printing','failed','uncertain');

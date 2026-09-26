-- One printer can print both the customer receipt and the kitchen tickets (ADR-024).
-- A shop with a single printer sets it to receipt_kitchen: it takes receipts, bills and shift reports
-- like a receipt printer, and kitchen tickets like a kitchen printer, with print routes if it has any.
ALTER TABLE printers DROP CONSTRAINT printers_role_check;
ALTER TABLE printers ADD CONSTRAINT printers_role_check
  CHECK (role IN ('receipt','kitchen','receipt_kitchen','label'));

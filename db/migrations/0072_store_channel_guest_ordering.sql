-- Whether guests may order a channel themselves (link, table QR, takeaway QR, order modes), apart from
-- whether the store runs it at all (`is_enabled`, which Servana Counter also obeys). "Ceritakan usaha"
-- and "Cabang baru" ask how guests order; the answer must not stop the cashier ringing up takeaway
-- (PM decision on #355, ADR-066). Default true: every existing channel keeps what its guests see now (D9).
-- Additive only: the previous app version ignores the column.
ALTER TABLE store_channels ADD COLUMN guest_ordering boolean NOT NULL DEFAULT true;

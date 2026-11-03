-- Optional phone number of a staff member (#612). Studio's staf page sets it; the shift anomaly check
-- (staff_number_earn) reads it, so a number a cashier gives for points that belongs to staff is noticed.
-- Stored as E.164, null when not given. Additive: the previous app version ignores the column.

ALTER TABLE memberships ADD COLUMN phone text CHECK (phone IS NULL OR phone ~ '^\+[0-9]{8,15}$');

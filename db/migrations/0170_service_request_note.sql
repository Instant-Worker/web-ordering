-- "Panggil staf" from Kak Servi carries the guest's last chat message so staff know why they are called
-- (issue #1126, ROB-10b). Additive and nullable: old rows and old app versions are unaffected. The text
-- is cut to 80 characters and stripped of numbers and secrets before it is stored (src/lib/ordering/guest-note.ts).
ALTER TABLE table_service_requests
  ADD COLUMN guest_note text CHECK (guest_note IS NULL OR char_length(guest_note) <= 80);

-- Counter and the kitchen ticket show which orders were made through Kak Servi's chat (ROB-10). `robot_arm` cannot say
-- that: it is set for every guest in the random split, control included, and control never sees the chat or an offer.
-- Additive: old orders and any reader that ignores the column are unaffected. No phone number or text is kept here.
ALTER TABLE orders ADD COLUMN via_robot boolean NOT NULL DEFAULT false;

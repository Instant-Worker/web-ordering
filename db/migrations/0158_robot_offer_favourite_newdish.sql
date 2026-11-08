-- Kak Servi offer ways 7 and 9, "favorit" and "coba menu baru" (ROB-05f, ADR-107). `favourite` was reserved by 0150; `newdish` is new.
-- Both read the guest's own order history, so they run only for a guest whose number was proven by a code. Each keeps its own switch
-- (`offer_ways_off`) and its own rows in `robot_offer_log`. Nothing here stores a customer or a number.

ALTER TABLE robot_settings DROP CONSTRAINT robot_settings_offer_ways_off_check;
ALTER TABLE robot_settings
  ADD CONSTRAINT robot_settings_offer_ways_off_check
  CHECK (offer_ways_off <@ ARRAY['complement', 'together', 'bundle', 'upsize', 'threshold', 'headcount', 'favourite', 'newdish', 'context']::text[]);

ALTER TABLE robot_offer_log DROP CONSTRAINT robot_offer_log_way_check;
ALTER TABLE robot_offer_log
  ADD CONSTRAINT robot_offer_log_way_check
  CHECK (way IN ('complement', 'together', 'bundle', 'upsize', 'threshold', 'headcount', 'favourite', 'newdish', 'context'));

-- A merchant that saved its offer rules before these ways existed keeps today's behaviour: the new ways start switched off.
UPDATE robot_settings
SET offer_ways_off = ARRAY(SELECT DISTINCT unnest(offer_ways_off || ARRAY['favourite', 'newdish']));

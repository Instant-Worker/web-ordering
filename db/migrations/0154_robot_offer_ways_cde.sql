-- Kak Servi offer ways 4 to 6 (ROB-05c, 05d, 05e, ADR-107): size step up, threshold nudge, headcount question.
-- Each keeps its own switch (`offer_ways_off`, added in 0150) and its own rows in `robot_offer_log`.

-- The threshold nudge exists only when the merchant sets both a rupiah amount and the reward text. Both or neither.
ALTER TABLE robot_settings
  ADD COLUMN threshold_rupiah integer CHECK (threshold_rupiah BETWEEN 1000 AND 5000000),
  ADD COLUMN threshold_reward text    CHECK (char_length(threshold_reward) BETWEEN 1 AND 60),
  ADD CONSTRAINT robot_settings_threshold_both CHECK ((threshold_rupiah IS NULL) = (threshold_reward IS NULL));

-- A merchant that saved its offer rules before these ways existed keeps today's behaviour: the new ways start switched off.
UPDATE robot_settings
SET offer_ways_off = ARRAY(SELECT DISTINCT unnest(offer_ways_off || ARRAY['upsize', 'threshold', 'headcount']));

-- The threshold nudge and the headcount question name no dish. Old rows all have one, so nothing existing changes.
ALTER TABLE robot_offer_log ALTER COLUMN dish_id DROP NOT NULL;

-- The number of people the guest chose (5 stands for 5 or more), on the row of the answered question.
ALTER TABLE robot_offer_log ADD COLUMN answer smallint CHECK (answer BETWEEN 1 AND 5);

-- POS job lease (review follow-up on PR #16). A worker that claims a push holds it until
-- lease_expires_at; a job still running after that is taken as abandoned and run again. The unique
-- index on live jobs ships in a later migration, once every instance runs code that tolerates it
-- (ADR-031: migrations stay safe for the version still serving traffic).
ALTER TABLE integration_jobs ADD COLUMN lease_expires_at timestamptz;
CREATE INDEX integration_jobs_lease ON integration_jobs (lease_expires_at) WHERE status = 'running';

-- A store can keep a category or dish on its menu all day even when the merchant schedules it
-- (review follow-up on PR #28). Before this, an empty store schedule meant "follow the merchant",
-- so the override could not be saved. The override is the store's own rows for every day from 00:00
-- to 24:00, marked always_on: a version that does not know the flag still reads them as open all day.
ALTER TABLE menu_schedules ADD COLUMN always_on boolean NOT NULL DEFAULT false;
ALTER TABLE menu_schedules ADD CONSTRAINT menu_schedules_always_on CHECK (
  NOT always_on OR (store_id IS NOT NULL AND start_time = '00:00' AND end_time = '24:00')
);

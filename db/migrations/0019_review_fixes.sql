-- One live job per integration, entity and action (review follow-up on PR #16). A second worker that
-- queues the same push at the same moment now hits this index instead of adding a duplicate job.
-- Existing duplicates keep the oldest live job; the rest are marked dead with a note.
UPDATE integration_jobs j
SET status = 'dead', last_error = 'duplicate of ' || keep.id
FROM (
  SELECT DISTINCT ON (integration_id, entity_type, entity_id, action) id, integration_id, entity_type, entity_id, action
  FROM integration_jobs
  WHERE status <> 'dead'
  ORDER BY integration_id, entity_type, entity_id, action, created_at, id
) keep
WHERE j.status <> 'dead'
  AND j.id <> keep.id
  AND j.integration_id = keep.integration_id
  AND j.entity_type = keep.entity_type
  AND j.entity_id = keep.entity_id
  AND j.action = keep.action;

CREATE UNIQUE INDEX integration_jobs_live_uq ON integration_jobs (integration_id, entity_type, entity_id, action)
  WHERE status <> 'dead';

-- A job whose worker died stays 'running'; its lease (next_run_at) lets another worker take it over.
CREATE INDEX integration_jobs_lease ON integration_jobs (next_run_at) WHERE status = 'running';

-- A store can keep a category or dish on its menu all day even when the merchant schedules it
-- (review follow-up on PR #28). Before this, an empty store schedule meant "follow the merchant",
-- so the override could not be saved. One row with always_on = true is that override.
ALTER TABLE menu_schedules ADD COLUMN always_on boolean NOT NULL DEFAULT false;
ALTER TABLE menu_schedules ALTER COLUMN day_of_week DROP NOT NULL;
ALTER TABLE menu_schedules ALTER COLUMN start_time DROP NOT NULL;
ALTER TABLE menu_schedules ALTER COLUMN end_time DROP NOT NULL;
ALTER TABLE menu_schedules ADD CONSTRAINT menu_schedules_always_on CHECK (
  CASE WHEN always_on
    THEN store_id IS NOT NULL AND day_of_week IS NULL AND start_time IS NULL AND end_time IS NULL
    ELSE day_of_week IS NOT NULL AND start_time IS NOT NULL AND end_time IS NOT NULL
  END
);

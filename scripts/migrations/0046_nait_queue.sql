-- NAIT that sends itself (build guide C1), first step: until OSPRI grants API access, each action in
-- the queue has its due date, goes out in a file NAIT takes, and is marked sent with NAIT's
-- confirmation. The old simulator marked actions "completed" without sending anything.

ALTER TABLE nait_queue
  ADD COLUMN IF NOT EXISTS event_date date,                       -- the day of the birth, move or death
  ADD COLUMN IF NOT EXISTS due_on date,                           -- the last day to do it (farm days)
  ADD COLUMN IF NOT EXISTS responsible_user_id uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS exported_at timestamp,
  ADD COLUMN IF NOT EXISTS export_batch_id uuid,
  ADD COLUMN IF NOT EXISTS sent_at timestamp,
  ADD COLUMN IF NOT EXISTS sent_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS confirmation varchar(200),             -- NAIT's reference for it
  ADD COLUMN IF NOT EXISTS overdue_notified_at timestamp;

-- Nothing the simulator "completed" reached NAIT
UPDATE nait_queue
SET status = 'pending',
    error_message = 'Marked done by the old simulator; it was never sent to NAIT'
WHERE status = 'completed';

ALTER TABLE nait_queue DROP CONSTRAINT IF EXISTS nait_queue_status_check;
ALTER TABLE nait_queue ADD CONSTRAINT nait_queue_status_check
  CHECK (status IN ('pending', 'exported', 'sent', 'by_processor', 'cancelled', 'failed'));
ALTER TABLE nait_queue DROP CONSTRAINT IF EXISTS nait_queue_sent_has_confirmation;
ALTER TABLE nait_queue ADD CONSTRAINT nait_queue_sent_has_confirmation
  CHECK (status <> 'sent' OR (sent_at IS NOT NULL AND confirmation IS NOT NULL));

CREATE INDEX IF NOT EXISTS nait_queue_due ON nait_queue (farm_id, status, due_on);

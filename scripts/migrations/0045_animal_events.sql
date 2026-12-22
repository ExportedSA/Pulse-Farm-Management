-- Animals arriving and leaving (build guide A2).
--
-- A sale, purchase, death, transfer or trip to the works is saved once for all its animals: the
-- register, the stock movement and a NAIT action per animal. The NAIT action carries a key for the
-- event (what happened and when), so saving the same event again never queues it twice.
CREATE UNIQUE INDEX IF NOT EXISTS nait_queue_event_key
  ON nait_queue (animal_id, action_type, (payload->>'eventKey'))
  WHERE payload ? 'eventKey';

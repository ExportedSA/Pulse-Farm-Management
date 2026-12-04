-- Mob moves and grazing history (build guide A4).
--
-- A mob is moved from paddock to paddock as one. Each move is a "stay" row in pasture_movements:
-- the mob, the paddock it went into, when it went in (moved_at) and when it left (left_at, filled
-- by its next move), with the mob's head count and stock class at the time. A stay has no animal.
-- The mob's tagged animals get their own rows as before, linked to the stay (stay_id), so each
-- animal's history and where it is now stay right; reports count the stay rows, never both.

ALTER TABLE pasture_movements ALTER COLUMN animal_id DROP NOT NULL;
ALTER TABLE pasture_movements ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES animal_groups(id);
ALTER TABLE pasture_movements ADD COLUMN IF NOT EXISTS stay_id uuid REFERENCES pasture_movements(id) ON DELETE CASCADE;
ALTER TABLE pasture_movements ADD COLUMN IF NOT EXISTS head_count integer CHECK (head_count IS NULL OR head_count >= 0);
ALTER TABLE pasture_movements ADD COLUMN IF NOT EXISTS stock_class varchar(80);
ALTER TABLE pasture_movements ADD COLUMN IF NOT EXISTS left_at timestamp;
ALTER TABLE pasture_movements DROP CONSTRAINT IF EXISTS pasture_movements_animal_or_mob;
ALTER TABLE pasture_movements ADD CONSTRAINT pasture_movements_animal_or_mob
  CHECK (animal_id IS NOT NULL OR group_id IS NOT NULL);
ALTER TABLE pasture_movements DROP CONSTRAINT IF EXISTS pasture_movements_left_after_in;
ALTER TABLE pasture_movements ADD CONSTRAINT pasture_movements_left_after_in
  CHECK (left_at IS NULL OR left_at >= moved_at);

-- A mob is in one paddock at a time
CREATE UNIQUE INDEX IF NOT EXISTS pasture_movements_open_stay
  ON pasture_movements (group_id) WHERE animal_id IS NULL AND left_at IS NULL;
CREATE INDEX IF NOT EXISTS pasture_movements_stays_by_paddock
  ON pasture_movements (farm_id, to_pasture_id, moved_at) WHERE animal_id IS NULL;
CREATE INDEX IF NOT EXISTS pasture_movements_by_group ON pasture_movements (group_id, moved_at) WHERE group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pasture_movements_by_animal ON pasture_movements (animal_id, moved_at) WHERE animal_id IS NOT NULL;

-- Every link to another farm table must be to this farm's own row (a stay has no animal, so its
-- farm comes from the mob)
DROP TRIGGER IF EXISTS pulse_farm_guard ON pasture_movements;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON pasture_movements
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard(
    'animal_groups', 'group_id', 'animals', 'animal_id', 'pasture_movements', 'stay_id',
    'pastures', 'from_pasture_id', 'pastures', 'to_pasture_id');

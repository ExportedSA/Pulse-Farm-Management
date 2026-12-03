-- Fence and capital works planner (build guide M3).
--
-- A planned fence, race or water line is drawn on the farm map. Its length is measured on the
-- ground (geography), and its cost is the length times a rate per metre the farmer enters; Pulse
-- never supplies a rate. A fence can be planned to split a paddock in two. The plan becomes a job on
-- the Jobs board; when that job is done the line goes onto the map (a fence line, a race, or a water
-- line asset) and a planned split really splits the paddock, with the boundary history kept.

CREATE TABLE IF NOT EXISTS capital_works (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  kind varchar(20) NOT NULL CHECK (kind IN ('fence', 'race', 'water_line')),
  name varchar(120),
  geom geography(LineString, 4326) NOT NULL,
  length_m numeric(10, 1) NOT NULL,
  rate_per_m numeric(10, 2) CHECK (rate_per_m IS NULL OR rate_per_m >= 0),  -- entered by the farmer
  fence_type varchar(60),
  splits_pasture_id uuid REFERENCES pastures(id),
  new_paddock_name varchar(100),
  job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,
  feature_id uuid REFERENCES map_features(id),
  status varchar(12) NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'scheduled', 'done', 'cancelled')),
  result jsonb,          -- what finishing it did: the new paddock and areas, or why the split couldn't be made
  notes text,
  created_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  completed_at timestamp
);
CREATE INDEX IF NOT EXISTS capital_works_farm_idx ON capital_works (farm_id, status);
CREATE INDEX IF NOT EXISTS capital_works_job_idx ON capital_works (job_id) WHERE job_id IS NOT NULL;

ALTER TABLE capital_works ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON capital_works;
CREATE POLICY farm_isolation ON capital_works
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON capital_works TO pulse_app;
-- Every link to another farm table must be to this farm's own row
DROP TRIGGER IF EXISTS pulse_farm_guard ON capital_works;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON capital_works
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('jobs', 'job_id', 'map_features', 'feature_id', 'pastures', 'splits_pasture_id');

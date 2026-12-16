-- Land and pasture reports (build guide L1-L6).
--
-- Most of these reports are worked out from records the farm already keeps (pasture walks, mob
-- moves, fertiliser and effluent records, feed records, the animal register). This adds what has to
-- be recorded for them:
--   * a mob stay's pre- and post-grazing covers, so a paddock grazed between two walks can still
--     give a growth rate (L1);
--   * crop and regrassing plans per paddock, with their harvests and the jobs that go with them (L3);
--   * lab soil tests per paddock or block of paddocks (L5).
-- Targets (pre-grazing cover, residual, rotation length) and feed budget intakes are what the
-- farmer enters, kept in farms.settings: nothing is assumed.

ALTER TABLE pasture_movements ADD COLUMN IF NOT EXISTS pre_grazing_cover integer
  CHECK (pre_grazing_cover IS NULL OR pre_grazing_cover BETWEEN 0 AND 10000);
ALTER TABLE pasture_movements ADD COLUMN IF NOT EXISTS post_grazing_cover integer
  CHECK (post_grazing_cover IS NULL OR post_grazing_cover BETWEEN 0 AND 10000);

CREATE TABLE IF NOT EXISTS paddock_crops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  pasture_id uuid NOT NULL REFERENCES pastures(id),
  kind varchar(10) NOT NULL DEFAULT 'crop' CHECK (kind IN ('crop', 'regrass')),
  crop varchar(120) NOT NULL,                    -- e.g. kale, fodder beet, ryegrass and clover
  cultivar varchar(120),
  planned_sowing date,
  sown_on date,
  seed_rate_kg_ha numeric(8, 2) CHECK (seed_rate_kg_ha IS NULL OR seed_rate_kg_ha > 0),
  cultivation varchar(200),                      -- e.g. direct drilled, full cultivation
  status varchar(10) NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'sown', 'harvested', 'finished', 'cancelled')),
  returned_on date,                              -- back in the grazing rotation
  notes text,
  created_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CHECK (status = 'planned' OR status = 'cancelled' OR sown_on IS NOT NULL),
  CHECK (returned_on IS NULL OR sown_on IS NULL OR returned_on >= sown_on)
);
-- A paddock has one crop in the ground at a time
CREATE UNIQUE INDEX IF NOT EXISTS paddock_crops_in_ground_idx ON paddock_crops (pasture_id) WHERE status IN ('sown', 'harvested');
CREATE INDEX IF NOT EXISTS paddock_crops_farm_idx ON paddock_crops (farm_id, status);

CREATE TABLE IF NOT EXISTS crop_harvests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  crop_id uuid NOT NULL REFERENCES paddock_crops(id) ON DELETE CASCADE,
  harvested_on date NOT NULL,
  amount numeric(10, 2) NOT NULL CHECK (amount > 0),
  unit varchar(6) NOT NULL CHECK (unit IN ('bales', 't DM')),
  kg_dm_per_bale numeric(8, 1) CHECK (kg_dm_per_bale IS NULL OR kg_dm_per_bale > 0),
  notes text,
  created_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crop_harvests_crop_idx ON crop_harvests (crop_id, harvested_on);

CREATE TABLE IF NOT EXISTS paddock_crop_jobs (
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  crop_id uuid NOT NULL REFERENCES paddock_crops(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  PRIMARY KEY (crop_id, job_id)
);

CREATE TABLE IF NOT EXISTS soil_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  pasture_ids jsonb NOT NULL DEFAULT '[]'::jsonb,  -- the paddocks the sample covers (a block can be several)
  sampled_on date NOT NULL,
  lab varchar(120),
  lab_ref varchar(120),                            -- the lab's sample or report number
  depth_mm integer CHECK (depth_mm IS NULL OR depth_mm > 0),
  results jsonb NOT NULL DEFAULT '[]'::jsonb,      -- [{ test, value, unit }] as the lab reports them
  source varchar(10) NOT NULL DEFAULT 'entered' CHECK (source IN ('entered', 'imported')),
  file_name varchar(255),
  notes text,
  created_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS soil_tests_farm_idx ON soil_tests (farm_id, sampled_on);

ALTER TABLE paddock_crops ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON paddock_crops;
CREATE POLICY farm_isolation ON paddock_crops
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON paddock_crops TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON paddock_crops;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON paddock_crops
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('pastures', 'pasture_id');

ALTER TABLE crop_harvests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON crop_harvests;
CREATE POLICY farm_isolation ON crop_harvests
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON crop_harvests TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON crop_harvests;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON crop_harvests
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('paddock_crops', 'crop_id');

ALTER TABLE paddock_crop_jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON paddock_crop_jobs;
CREATE POLICY farm_isolation ON paddock_crop_jobs
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON paddock_crop_jobs TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON paddock_crop_jobs;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON paddock_crop_jobs
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('paddock_crops', 'crop_id', 'jobs', 'job_id');

ALTER TABLE soil_tests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON soil_tests;
CREATE POLICY farm_isolation ON soil_tests
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON soil_tests TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON soil_tests;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON soil_tests
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();

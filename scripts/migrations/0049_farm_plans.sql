-- Farm environment plans and freshwater farm plans (build guide C4).
--
-- A plan follows its region's template (server/farm-plan-templates), recorded with the template's
-- version. Waterways, critical source areas, erosion-prone areas and the rest are map features on
-- the farm's "Freshwater (farm plan)" layer, so they are not stored here. A plan has land units
-- (groups of paddocks with risk ratings) and actions; an action with a due date can become a job,
-- and is done when its job is.

CREATE TABLE IF NOT EXISTS farm_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  template_key varchar(40) NOT NULL,
  template_version text NOT NULL,
  name varchar(200) NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,       -- property and certification answers, by field key
  areas jsonb NOT NULL DEFAULT '[]'::jsonb,         -- optional management areas included (zone-specific)
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,       -- per target: practices in place and notes
  created_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
-- One current plan per farm; archived plans are kept
CREATE UNIQUE INDEX IF NOT EXISTS farm_plans_current_idx ON farm_plans (farm_id) WHERE status <> 'archived';

CREATE TABLE IF NOT EXISTS farm_plan_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  plan_id uuid NOT NULL REFERENCES farm_plans(id) ON DELETE CASCADE,
  name varchar(120) NOT NULL,
  pasture_ids jsonb NOT NULL DEFAULT '[]'::jsonb,   -- the paddocks in this land unit
  land_use varchar(120),
  irrigated boolean NOT NULL DEFAULT false,
  winter_grazing boolean NOT NULL DEFAULT false,
  effluent boolean NOT NULL DEFAULT false,
  risks jsonb NOT NULL DEFAULT '{}'::jsonb,         -- template risk column key -> low / medium / high
  strengths text,
  weaknesses text,
  notes text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS farm_plan_units_plan_idx ON farm_plan_units (plan_id, sort_order);

CREATE TABLE IF NOT EXISTS farm_plan_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  plan_id uuid NOT NULL REFERENCES farm_plans(id) ON DELETE CASCADE,
  area_key varchar(40),                             -- the management area it serves, if any
  target_code varchar(10),
  text varchar(500) NOT NULL,
  category varchar(20),                             -- freshwater farm plans: catchment / regulated / supplementary
  existing boolean NOT NULL DEFAULT false,          -- already being done (true) or new
  unit_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  map_feature_id uuid REFERENCES map_features(id) ON DELETE SET NULL,
  due_date date,
  job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,
  state varchar(12) NOT NULL DEFAULT 'planned' CHECK (state IN ('planned', 'in_progress', 'done', 'cancelled')),
  done_at timestamp,
  notes text,
  created_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS farm_plan_actions_plan_idx ON farm_plan_actions (plan_id, due_date);
CREATE INDEX IF NOT EXISTS farm_plan_actions_job_idx ON farm_plan_actions (job_id) WHERE job_id IS NOT NULL;

ALTER TABLE farm_plans ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON farm_plans;
CREATE POLICY farm_isolation ON farm_plans
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON farm_plans TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON farm_plans;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON farm_plans
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();

ALTER TABLE farm_plan_units ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON farm_plan_units;
CREATE POLICY farm_isolation ON farm_plan_units
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON farm_plan_units TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON farm_plan_units;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON farm_plan_units
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('farm_plans', 'plan_id');

ALTER TABLE farm_plan_actions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON farm_plan_actions;
CREATE POLICY farm_isolation ON farm_plan_actions
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON farm_plan_actions TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON farm_plan_actions;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON farm_plan_actions
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('farm_plans', 'plan_id', 'map_features', 'map_feature_id', 'jobs', 'job_id');

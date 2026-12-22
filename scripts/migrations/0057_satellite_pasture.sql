-- Satellite pasture layer (build guide X2): a Sentinel-2 vegetation index (NDVI) per paddock from the
-- public Earth Search catalogue, kept per image so an image is read once. Estimates of cover are worked
-- out from these against the farm's own pasture walks when shown; they never go into reports.

CREATE TABLE IF NOT EXISTS satellite_scenes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  scene_id varchar(80) NOT NULL,           -- the image's id in the catalogue, e.g. S2B_60HUD_20261218_0_L2A
  image_at timestamptz NOT NULL,
  cloud_cover numeric(5, 2),               -- the whole image's cloud cover, per cent
  paddocks_read integer NOT NULL DEFAULT 0,
  error text,
  read_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (farm_id, scene_id)
);

CREATE TABLE IF NOT EXISTS satellite_readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  pasture_id uuid NOT NULL REFERENCES pastures(id) ON DELETE CASCADE,
  scene_id varchar(80) NOT NULL,
  image_at timestamptz NOT NULL,
  cloud_cover numeric(5, 2),
  clear_fraction numeric(4, 3) NOT NULL,   -- share of the paddock's pixels free of cloud, shadow and snow
  pixels integer NOT NULL,
  ndvi numeric(5, 4),                      -- mean over the clear pixels; null when none were clear
  read_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pasture_id, scene_id)
);
CREATE INDEX IF NOT EXISTS satellite_readings_farm_time ON satellite_readings (farm_id, image_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['satellite_scenes', 'satellite_readings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS farm_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY farm_isolation ON %I USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO pulse_app', t);
    EXECUTE format('DROP TRIGGER IF EXISTS pulse_farm_guard ON %I', t);
  END LOOP;
END $$;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON satellite_scenes FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON satellite_readings FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('pastures', 'pasture_id');

-- Farm assets on the map (build guide M1).
--
-- Troughs, gates, culverts, bridges, bores, sheds, effluent ponds and water lines are map features
-- with an asset type, on the farm's "Farm assets" layer (made by the app with the other default
-- layers). Their photos are attachments (entity_type 'map_asset'); their chat is a context channel
-- (context_type 'asset'). Equipment can have a location. A job made from an asset or a machine
-- keeps a link to it, so the asset can list its jobs and the job is pinned where the asset is.

ALTER TABLE map_features ADD COLUMN IF NOT EXISTS asset_type varchar(30);
ALTER TABLE map_features DROP CONSTRAINT IF EXISTS map_features_asset_type_check;
ALTER TABLE map_features ADD CONSTRAINT map_features_asset_type_check CHECK (asset_type IS NULL OR asset_type IN
  ('trough', 'gate', 'culvert', 'bridge', 'bore', 'shed', 'effluent_pond', 'water_line'));
CREATE INDEX IF NOT EXISTS map_features_assets_idx ON map_features (farm_id, asset_type)
  WHERE asset_type IS NOT NULL AND deleted_at IS NULL;

-- Where a machine is (optional), and when that was last set
ALTER TABLE equipment ADD COLUMN IF NOT EXISTS latitude numeric(10, 7);
ALTER TABLE equipment ADD COLUMN IF NOT EXISTS longitude numeric(10, 7);
ALTER TABLE equipment ADD COLUMN IF NOT EXISTS located_at timestamp;

-- The asset or machine a job was made from
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS map_feature_id uuid REFERENCES map_features(id);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS equipment_id uuid REFERENCES equipment(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS jobs_map_feature_idx ON jobs (map_feature_id) WHERE map_feature_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS jobs_equipment_idx ON jobs (equipment_id) WHERE equipment_id IS NOT NULL;

-- A chat channel for an asset
ALTER TYPE channel_context_type ADD VALUE IF NOT EXISTS 'asset';

-- The farm guard on jobs checks every link to another farm table, now including the asset and the
-- machine (a job can't point at another farm's trough or tractor). Rebuilt from the table's links,
-- as in 0038.
DO $$
DECLARE
  l record;
  args text := '';
BEGIN
  FOR l IN
    SELECT p.relname AS parent, a.attname AS col
    FROM pg_constraint k
    JOIN pg_class p ON p.oid = k.confrelid
    JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
    JOIN pg_attribute pk ON pk.attrelid = k.confrelid AND pk.attnum = k.confkey[1]
    WHERE k.conrelid = 'jobs'::regclass AND k.contype = 'f' AND array_length(k.conkey, 1) = 1
      AND pk.attname = 'id' AND a.attname <> 'farm_id' AND p.relname <> 'farms'
      AND EXISTS (SELECT 1 FROM pg_attribute f WHERE f.attrelid = p.oid AND f.attname = 'farm_id' AND NOT f.attisdropped)
    ORDER BY p.relname, a.attname
  LOOP
    args := args || CASE WHEN args = '' THEN '' ELSE ', ' END || quote_literal(l.parent) || ', ' || quote_literal(l.col);
  END LOOP;
  DROP TRIGGER IF EXISTS pulse_farm_guard ON jobs;
  EXECUTE format('CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard(%s)', args);
END $$;

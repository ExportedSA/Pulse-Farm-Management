-- Phones and partners (build guide R3, R4, R5, R6).

-- R4: daily milk supply from a Farm Source download. One row per collection day per source, so the
-- same file can be loaded again without doubling up.
ALTER TABLE milk_records ADD COLUMN IF NOT EXISTS milk_solids_kg numeric(10, 2);
ALTER TABLE milk_records ADD COLUMN IF NOT EXISTS fat_kg numeric(10, 2);
ALTER TABLE milk_records ADD COLUMN IF NOT EXISTS protein_kg numeric(10, 2);
ALTER TABLE milk_records ADD COLUMN IF NOT EXISTS grade varchar(100);
ALTER TABLE milk_records ADD COLUMN IF NOT EXISTS source varchar(30);   -- 'farm-source' when brought in from a file
CREATE UNIQUE INDEX IF NOT EXISTS milk_records_source_day ON milk_records (farm_id, source, date) WHERE source IS NOT NULL;

-- R3: where an imported herd test, mating or calving came from, so a second load skips it
ALTER TABLE breeding_records ADD COLUMN IF NOT EXISTS source varchar(30);
ALTER TABLE calving_records ADD COLUMN IF NOT EXISTS source varchar(30);

-- R6: proof of spreading from a TracMap or C-Dax file, checked against a fertiliser or effluent record
CREATE TABLE IF NOT EXISTS spreading_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  record_id uuid NOT NULL REFERENCES farm_records(id) ON DELETE CASCADE,
  source varchar(30) NOT NULL,               -- 'tracmap', 'cdax' or 'other'
  file_name varchar(255) NOT NULL,
  swath_m numeric(6, 2),                     -- when the file held driven lines, the spread width used
  covered jsonb NOT NULL,                    -- GeoJSON (Multi)Polygon the file says was covered
  planned_ha numeric(10, 3) NOT NULL,
  covered_ha numeric(10, 3) NOT NULL,        -- of the planned area
  missed_ha numeric(10, 3) NOT NULL,
  outside_ha numeric(10, 3) NOT NULL,        -- spread outside the planned area
  flagged boolean NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS spreading_proofs_record ON spreading_proofs (record_id, created_at DESC);

ALTER TABLE spreading_proofs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON spreading_proofs;
CREATE POLICY farm_isolation ON spreading_proofs
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid)
  WITH CHECK (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
DROP TRIGGER IF EXISTS pulse_farm_guard ON spreading_proofs;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON spreading_proofs
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('farm_records', 'record_id');

-- R5: a farm's link to its Xero organisation. Tokens are encrypted by the server before storage.
CREATE TABLE IF NOT EXISTS xero_connections (
  farm_id uuid PRIMARY KEY DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  tenant_id varchar(64) NOT NULL,
  tenant_name varchar(255),
  tokens text NOT NULL,                       -- encrypted { access_token, refresh_token, expires_at }
  scopes text NOT NULL,
  connected_by uuid NOT NULL REFERENCES users(id),
  connected_at timestamptz NOT NULL DEFAULT now(),
  refreshed_at timestamptz
);
ALTER TABLE xero_connections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON xero_connections;
CREATE POLICY farm_isolation ON xero_connections
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid)
  WITH CHECK (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
DROP TRIGGER IF EXISTS pulse_farm_guard ON xero_connections;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON xero_connections FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();

-- R5: which expenses have gone to Xero, as which draft bill
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS xero_invoice_id varchar(64);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS xero_sent_at timestamptz;

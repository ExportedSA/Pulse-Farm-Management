-- Performance and cull ranking (build guide X4): the farmer's weightings, and each season's saved
-- keep and cull list (the ranking itself is worked out from the records each time).

CREATE TABLE IF NOT EXISTS cow_ranking_settings (
  farm_id uuid PRIMARY KEY DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  weights jsonb NOT NULL,
  cull_percent integer NOT NULL DEFAULT 10 CHECK (cull_percent BETWEEN 0 AND 100),
  updated_by uuid REFERENCES users(id),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cow_ranking_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  season_starts_on date NOT NULL,
  season_ends_on date NOT NULL,
  weights jsonb NOT NULL,
  cull_percent integer NOT NULL,
  entries jsonb NOT NULL,                  -- [{ animalId, tag, rank, score, list, changedByHand, why }]
  saved_by uuid REFERENCES users(id),
  saved_at timestamp NOT NULL DEFAULT now(),
  UNIQUE (farm_id, season_starts_on)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cow_ranking_settings', 'cow_ranking_lists'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS farm_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY farm_isolation ON %I USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO pulse_app', t);
    EXECUTE format('DROP TRIGGER IF EXISTS pulse_farm_guard ON %I', t);
    EXECUTE format('CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard()', t);
  END LOOP;
END $$;

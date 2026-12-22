-- Bail alerts (build guide X1): a cow on milk withholding read at a bail. Kept once per Stride read,
-- so a resent batch doesn't raise the alert twice. Staff mark them seen.

CREATE TABLE IF NOT EXISTS shed_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  gateway_id uuid NOT NULL REFERENCES hardware_gateways(id),
  event_client_id varchar(64) NOT NULL,     -- the read's id from Stride (shed_events.client_id)
  animal_id uuid REFERENCES animals(id) ON DELETE SET NULL,
  eid varchar(50),
  bail integer,
  occurred_at timestamptz NOT NULL,
  message text NOT NULL,
  seen_by uuid REFERENCES users(id),
  seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gateway_id, event_client_id)
);
CREATE INDEX IF NOT EXISTS shed_alerts_farm_time ON shed_alerts (farm_id, occurred_at DESC);

ALTER TABLE shed_alerts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON shed_alerts;
CREATE POLICY farm_isolation ON shed_alerts USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON shed_alerts TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON shed_alerts;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON shed_alerts FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('hardware_gateways', 'gateway_id', 'animals', 'animal_id');

-- Draft rules from more of the farm's records (X1): mated, on a vet visit, drying off, treated for lameness
ALTER TABLE shed_draft_rules DROP CONSTRAINT IF EXISTS shed_draft_rules_condition_type_check;
ALTER TABLE shed_draft_rules ADD CONSTRAINT shed_draft_rules_condition_type_check CHECK (condition_type IN
  ('milk_withholding', 'dose_due', 'in_group', 'heat', 'cow_numbers', 'mating', 'vet_check', 'dry_off', 'lameness'));

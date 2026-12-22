-- The weekly farm report (build guide X5): each week's report as built, the owner's note, and who
-- the owner sent it on to.

CREATE TABLE IF NOT EXISTS weekly_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  week_starts_on date NOT NULL,            -- a Monday on the farm's clock
  report jsonb NOT NULL,
  note text,
  built_at timestamp NOT NULL DEFAULT now(),
  emailed_at timestamp,                    -- emailed to the owners
  UNIQUE (farm_id, week_starts_on)
);

CREATE TABLE IF NOT EXISTS weekly_report_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  report_id uuid NOT NULL REFERENCES weekly_reports(id) ON DELETE CASCADE,
  sent_to varchar(255) NOT NULL,
  sent_by uuid REFERENCES users(id),
  sent_at timestamp NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['weekly_reports', 'weekly_report_sends'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS farm_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY farm_isolation ON %I USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid)$p$, t);
    EXECUTE format('DROP TRIGGER IF EXISTS pulse_farm_guard ON %I', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON weekly_reports TO pulse_app;
-- The send log is only added to
GRANT SELECT, INSERT ON weekly_report_sends TO pulse_app;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON weekly_reports FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON weekly_report_sends FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('weekly_reports', 'report_id');

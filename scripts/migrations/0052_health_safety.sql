-- Health and safety (build guide S1-S4).
--
-- S1  The farm's own list of competencies; a training record can show one; a job can require one;
--     safety meeting records, whose actions become jobs.
-- S2  One emergency plan per farm (contacts, what to do, nearest medical help). Assembly points are
--     the points of interest already on the farm map.
-- S3  Location sharing while clocked in (opt-in, after the staff notice), the location points kept
--     for the period the owner sets, lone-worker timers, alerts (overdue and SOS) and emergency
--     broadcasts with who they reached.
-- S4  What a visitor's or contractor's check-in records: where they're going, the hazards they
--     acknowledged, the induction and plan shown, the contractor they're with, and when they expect
--     to leave (for the sign-out reminder).

-- ===== S1 =====
CREATE TABLE IF NOT EXISTS safety_competencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  name varchar(120) NOT NULL,
  description text,
  job_categories jsonb NOT NULL DEFAULT '[]'::jsonb,  -- jobs of these categories need it (e.g. spray)
  archived_at timestamp,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS safety_competencies_name_idx ON safety_competencies (farm_id, lower(name)) WHERE archived_at IS NULL;

ALTER TABLE staff_certifications ADD COLUMN IF NOT EXISTS competency_id uuid REFERENCES safety_competencies(id);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS required_competency_id uuid REFERENCES safety_competencies(id);

CREATE TABLE IF NOT EXISTS safety_meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  held_on date NOT NULL,
  topics text NOT NULL,
  notes text,
  attendee_ids jsonb NOT NULL DEFAULT '[]'::jsonb,   -- farm members who attended
  other_attendees text,                              -- anyone else, by name
  hazard_ids jsonb NOT NULL DEFAULT '[]'::jsonb,     -- hazards from the register that were discussed
  created_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS safety_meetings_farm_idx ON safety_meetings (farm_id, held_on);

CREATE TABLE IF NOT EXISTS safety_meeting_jobs (
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  meeting_id uuid NOT NULL REFERENCES safety_meetings(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  PRIMARY KEY (meeting_id, job_id)
);

-- ===== S2 =====
CREATE TABLE IF NOT EXISTS emergency_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id) UNIQUE,
  contacts jsonb NOT NULL DEFAULT '[]'::jsonb,       -- [{ name, role, phone }]
  procedures jsonb NOT NULL DEFAULT '{}'::jsonb,     -- { fire, flood, chemical_spill, effluent_pond, injury }: what to do
  medical jsonb NOT NULL DEFAULT '{}'::jsonb,        -- the nearest medical help, as the farmer enters it
  notes text,
  updated_by uuid REFERENCES users(id),
  updated_at timestamp NOT NULL DEFAULT now()
);

-- ===== S3 =====
CREATE TABLE IF NOT EXISTS staff_location_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  user_id uuid NOT NULL REFERENCES users(id),
  notice_version varchar(40) NOT NULL,               -- the staff notice they were shown
  opted_in_at timestamp NOT NULL DEFAULT now(),
  withdrawn_at timestamp
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_location_consents_open_idx ON staff_location_consents (farm_id, user_id) WHERE withdrawn_at IS NULL;

CREATE TABLE IF NOT EXISTS staff_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  user_id uuid NOT NULL REFERENCES users(id),
  recorded_at timestamp NOT NULL DEFAULT now(),
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  accuracy_m double precision CHECK (accuracy_m IS NULL OR accuracy_m >= 0)
);
CREATE INDEX IF NOT EXISTS staff_locations_user_idx ON staff_locations (farm_id, user_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS safety_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  user_id uuid NOT NULL REFERENCES users(id),
  kind varchar(10) NOT NULL CHECK (kind IN ('overdue', 'sos')),
  raised_at timestamp NOT NULL DEFAULT now(),
  -- The location it was raised with (kept with the alert, whatever the retention period)
  lat double precision, lng double precision, accuracy_m double precision, location_at timestamp,
  message text,
  resolved_by uuid REFERENCES users(id),
  resolved_at timestamp
);
CREATE INDEX IF NOT EXISTS safety_alerts_farm_idx ON safety_alerts (farm_id, raised_at DESC);

CREATE TABLE IF NOT EXISTS lone_worker_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  user_id uuid NOT NULL REFERENCES users(id),
  interval_minutes integer NOT NULL CHECK (interval_minutes BETWEEN 5 AND 720),
  started_at timestamp NOT NULL DEFAULT now(),
  next_due_at timestamp NOT NULL,
  last_ok_at timestamp,
  ended_at timestamp,
  alert_id uuid REFERENCES safety_alerts(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS lone_worker_open_idx ON lone_worker_sessions (farm_id, user_id) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS safety_broadcasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  sent_by uuid NOT NULL REFERENCES users(id),
  message text NOT NULL,
  sent_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS safety_broadcast_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  broadcast_id uuid NOT NULL REFERENCES safety_broadcasts(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id),                         -- staff
  sign_in_id uuid REFERENCES visitor_sign_ins(id),           -- a checked-in visitor or contractor
  name varchar(255),
  channels jsonb NOT NULL DEFAULT '[]'::jsonb,               -- ["app", "push", "text", "check-in page"]
  seen_at timestamp,
  CHECK ((user_id IS NULL) <> (sign_in_id IS NULL))
);
CREATE INDEX IF NOT EXISTS safety_broadcast_recipients_idx ON safety_broadcast_recipients (broadcast_id);

-- ===== S4 =====
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS destination_pasture_id uuid REFERENCES pastures(id);
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS destination_note varchar(255);
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS hazards_acknowledged jsonb NOT NULL DEFAULT '[]'::jsonb;  -- [{ id, title }]
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS hazards_acknowledged_at timestamp;
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS induction_completed boolean NOT NULL DEFAULT false;
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS plan_shown boolean NOT NULL DEFAULT false;
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS contractor_id uuid REFERENCES contractors(id);
-- Said they're a contractor (whether or not they're on the farm's contractor list)
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS is_contractor boolean NOT NULL DEFAULT false;
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS check_in_method varchar(10) NOT NULL DEFAULT 'qr' CHECK (check_in_method IN ('qr', 'location'));
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS expected_out_at timestamp;
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS reminder_sent_at timestamp;
ALTER TABLE visitor_sign_ins ADD COLUMN IF NOT EXISTS notes text;

-- ===== Farm isolation =====
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['safety_competencies', 'safety_meetings', 'safety_meeting_jobs', 'emergency_plans',
    'staff_location_consents', 'staff_locations', 'safety_alerts', 'lone_worker_sessions', 'safety_broadcasts',
    'safety_broadcast_recipients'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS farm_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY farm_isolation ON %I USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO pulse_app', t);
    EXECUTE format('DROP TRIGGER IF EXISTS pulse_farm_guard ON %I', t);
  END LOOP;
END $$;

CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON safety_competencies FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON safety_meetings FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON safety_meeting_jobs FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('safety_meetings', 'meeting_id', 'jobs', 'job_id');
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON emergency_plans FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON staff_location_consents FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON staff_locations FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON safety_alerts FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON lone_worker_sessions FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('safety_alerts', 'alert_id');
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON safety_broadcasts FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON safety_broadcast_recipients FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('safety_broadcasts', 'broadcast_id', 'visitor_sign_ins', 'sign_in_id');

-- New links on existing tables are checked against the same farm too
DROP TRIGGER IF EXISTS pulse_farm_guard ON staff_certifications;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON staff_certifications
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('staff_profiles', 'staff_profile_id', 'safety_competencies', 'competency_id');
DROP TRIGGER IF EXISTS pulse_farm_guard ON jobs;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('equipment', 'equipment_id', 'farm_records', 'completion_record_id', 'map_features', 'map_feature_id', 'pastures', 'pasture_id', 'safety_competencies', 'required_competency_id');
DROP TRIGGER IF EXISTS pulse_farm_guard ON visitor_sign_ins;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON visitor_sign_ins
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('visitors', 'visitor_id', 'pastures', 'destination_pasture_id', 'contractors', 'contractor_id');

-- People and access (build guide P1-P2).
--
-- P1  What the farm asks of each kind of contractor (documents, with or without an expiry, and
--     questions), the contractor's own answers given from an emailed link (only the link's SHA-256
--     is kept), the Pulse sign-in that belongs to the contractor (so job assignments can be
--     checked), and the expiry reminders already sent for each document.
-- P2  Outside people (vet, accountant, auditor, consultant, family) invited with an end date and a
--     fixed area of the farm's records; and a vet's authorisation of a medicine's treatment plan.

-- ===== P1 =====
CREATE TABLE IF NOT EXISTS contractor_requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  service_type varchar(100),                 -- empty: every kind of contractor
  kind varchar(10) NOT NULL CHECK (kind IN ('document', 'question')),
  label varchar(200) NOT NULL,
  document_type varchar(100),                -- documents: insurance, hs_policy, certificate, other
  has_expiry boolean NOT NULL DEFAULT true,  -- documents: the contractor gives its expiry date
  required boolean NOT NULL DEFAULT true,
  sort integer NOT NULL DEFAULT 0,
  archived_at timestamp,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contractor_requirements_farm_idx ON contractor_requirements (farm_id, service_type);

ALTER TABLE contractors ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES users(id);
ALTER TABLE contractors ADD COLUMN IF NOT EXISTS prequal_token_hash varchar(64);
ALTER TABLE contractors ADD COLUMN IF NOT EXISTS prequal_link_expires_at timestamp;
ALTER TABLE contractors ADD COLUMN IF NOT EXISTS prequal_link_sent_at timestamp;
ALTER TABLE contractors ADD COLUMN IF NOT EXISTS prequal_submitted_at timestamp;
ALTER TABLE contractors ADD COLUMN IF NOT EXISTS prequal_answers jsonb NOT NULL DEFAULT '{}'::jsonb;  -- { requirementId: answer }
CREATE UNIQUE INDEX IF NOT EXISTS contractors_prequal_token_idx ON contractors (prequal_token_hash) WHERE prequal_token_hash IS NOT NULL;

ALTER TABLE contractor_documents ADD COLUMN IF NOT EXISTS requirement_id uuid REFERENCES contractor_requirements(id);
ALTER TABLE contractor_documents ADD COLUMN IF NOT EXISTS from_contractor boolean NOT NULL DEFAULT false;
ALTER TABLE contractor_documents ADD COLUMN IF NOT EXISTS reminders_sent jsonb NOT NULL DEFAULT '[]'::jsonb;  -- ["<expiry>:30", "<expiry>:0"]

-- ===== P2 =====
ALTER TABLE farm_invitations ADD COLUMN IF NOT EXISTS guest_kind varchar(20);
ALTER TABLE farm_invitations ADD COLUMN IF NOT EXISTS access_ends_on date;

CREATE TABLE IF NOT EXISTS farm_guest_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind varchar(20) NOT NULL CHECK (kind IN ('vet', 'accountant', 'auditor', 'consultant', 'family')),
  ends_on date NOT NULL,                     -- it stops working at the start of this day, on the farm's clock
  invited_by uuid REFERENCES users(id),
  revoked_at timestamp,
  revoked_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  UNIQUE (farm_id, user_id)
);

CREATE TABLE IF NOT EXISTS vet_authorisations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  product_id uuid NOT NULL REFERENCES products(id),
  plan text NOT NULL,                        -- the treatment plan as the vet authorised it
  conditions text,                           -- what it is for, and any limits
  valid_until date NOT NULL,
  vet_user_id uuid NOT NULL REFERENCES users(id),
  vet_name varchar(255) NOT NULL,
  vet_registration varchar(40),              -- as the vet gives it
  authorised_at timestamp NOT NULL DEFAULT now(),
  revoked_at timestamp,
  revoked_by uuid REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS vet_authorisations_product_idx ON vet_authorisations (farm_id, product_id);

-- ===== Farm isolation =====
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contractor_requirements', 'farm_guest_access', 'vet_authorisations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS farm_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY farm_isolation ON %I USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO pulse_app', t);
    EXECUTE format('DROP TRIGGER IF EXISTS pulse_farm_guard ON %I', t);
  END LOOP;
END $$;

CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON contractor_requirements FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON farm_guest_access FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON vet_authorisations FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('products', 'product_id');

-- A contractor's document must belong to the contractor's farm, and so must its requirement
DROP TRIGGER IF EXISTS pulse_farm_guard ON contractor_documents;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON contractor_documents
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('contractors', 'contractor_id', 'contractor_requirements', 'requirement_id');

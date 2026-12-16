-- 12-month audit pack and auditor links (build guide C5).
--
-- A pack is saved when it's built, so what an auditor sees through a link is exactly what was built.
-- A link is a random token (only its SHA-256 is stored) that expires, can be revoked, and opens
-- the pack read-only. Every time it's opened or a file is downloaded through it, a view is logged.

CREATE TABLE IF NOT EXISTS audit_packs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  period_from date NOT NULL,
  period_to date NOT NULL,
  pack jsonb NOT NULL,                    -- the built pack: every section's rows, notes and sources
  build_ms integer NOT NULL,
  built_by uuid REFERENCES users(id),
  built_at timestamp NOT NULL DEFAULT now(),
  CHECK (period_from <= period_to)
);
CREATE INDEX IF NOT EXISTS audit_packs_farm_idx ON audit_packs (farm_id, built_at DESC);

CREATE TABLE IF NOT EXISTS audit_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  pack_id uuid NOT NULL REFERENCES audit_packs(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL UNIQUE,    -- SHA-256 of the token in the link, hex
  label varchar(200) NOT NULL,            -- who it's for, e.g. the auditor's name
  expires_at timestamp NOT NULL,
  revoked_at timestamp,
  revoked_by uuid REFERENCES users(id),
  created_by uuid REFERENCES users(id),
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_links_pack_idx ON audit_links (farm_id, pack_id);

CREATE TABLE IF NOT EXISTS audit_link_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  farm_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.farm_id', true), '')::uuid REFERENCES farms(id),
  link_id uuid NOT NULL REFERENCES audit_links(id) ON DELETE CASCADE,
  viewed_at timestamp NOT NULL DEFAULT now(),
  what varchar(80) NOT NULL,              -- page, pdf, csv zip, or a section's csv
  ip varchar(64),
  user_agent varchar(300)
);
CREATE INDEX IF NOT EXISTS audit_link_views_link_idx ON audit_link_views (link_id, viewed_at DESC);

ALTER TABLE audit_packs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON audit_packs;
CREATE POLICY farm_isolation ON audit_packs
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_packs TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON audit_packs;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON audit_packs
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard();

ALTER TABLE audit_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON audit_links;
CREATE POLICY farm_isolation ON audit_links
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_links TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON audit_links;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON audit_links
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('audit_packs', 'pack_id');

-- The view log is only added to: no updates or deletes through the app
ALTER TABLE audit_link_views ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS farm_isolation ON audit_link_views;
CREATE POLICY farm_isolation ON audit_link_views
  USING (farm_id = NULLIF(current_setting('app.farm_id', true), '')::uuid);
GRANT SELECT, INSERT ON audit_link_views TO pulse_app;
DROP TRIGGER IF EXISTS pulse_farm_guard ON audit_link_views;
CREATE TRIGGER pulse_farm_guard BEFORE INSERT OR UPDATE ON audit_link_views
  FOR EACH ROW EXECUTE FUNCTION pulse_farm_guard('audit_links', 'link_id');

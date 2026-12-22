-- Pulse no longer covers NZFAP (the user's decision, 5 Dec 2026). These four tables held only
-- NZFAP's standards, checks, audits and documents and nothing else refers to them.
-- Dev had 8 seeded standards and no farm data in the other three when this was written.
-- Check production's counts before applying there.

DROP TABLE IF EXISTS compliance_checks;
DROP TABLE IF EXISTS compliance_audits;
DROP TABLE IF EXISTS compliance_documents;
DROP TABLE IF EXISTS compliance_standards;

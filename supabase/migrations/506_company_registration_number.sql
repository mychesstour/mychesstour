-- =============================================================================
-- 506 — A company gives its new 12-digit SSM number (#1174)
--
-- SSM gives a company two numbers for one registration: the old one
-- (1234567-X) and, since 2019, a 12-digit one. Taking only the new one keeps a
-- company from appearing under both. The API strips spaces and dashes before it
-- stores the number. Societies and sports bodies keep their registry's format.
--
-- This fails if a company's application already holds anything else. There are
-- no real applications yet, and the staging seed has no companies.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

ALTER TABLE organization_applications
  ADD CONSTRAINT chk_organization_applications_company_registration_number
    CHECK (entity_type <> 'company' OR registration_number ~ '^[0-9]{12}$');

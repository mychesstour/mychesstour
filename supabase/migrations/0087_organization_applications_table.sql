-- =============================================================================
-- organization_applications (#1095)
-- History of an organizer application (#582). Append-only: every submission
-- is a new row and is never overwritten; a resubmission after a rejection adds
-- another row. The only change a row takes is its review, pending → approved
-- or rejected (guard_organization_application_review, 0088). entity_type
-- decides which documents and registration number are needed; sports_body
-- also asks for the sports-body pricing plan, which the reviewer grants or
-- refuses separately (organization_pricing_plans). Written server-side only.
--
-- A company gives its 12-digit SSM number (#1174). SSM gives a company two
-- numbers for one registration, the old one (1234567-X) and, since 2019, a
-- 12-digit one; taking only the new one keeps a company from appearing under
-- both. The API strips spaces and dashes before it stores the number. Societies
-- and sports bodies keep their registry's format.
-- =============================================================================

CREATE TYPE org_entity_type AS ENUM ('sports_body', 'company', 'society', 'institution', 'independent');

CREATE TABLE organization_applications (
  id                   integer GENERATED ALWAYS AS IDENTITY,
  organization_id      uuid NOT NULL,
  registered_name      varchar(255) NOT NULL,
  registration_number  varchar(100),
  entity_type          org_entity_type NOT NULL,
  past_tournament_refs text,
  status               approval_status NOT NULL DEFAULT 'pending',
  submitted_by         uuid,
  submitted_at         timestamptz NOT NULL DEFAULT now(),
  reviewed_by          uuid,
  reviewed_at          timestamptz,
  review_note          text,

  CONSTRAINT organization_applications_pkey PRIMARY KEY (id),
  CONSTRAINT organization_applications_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT organization_applications_submitted_by_fkey FOREIGN KEY (submitted_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT organization_applications_reviewed_by_fkey FOREIGN KEY (reviewed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_organization_applications_registration_number
    CHECK ((entity_type IN ('independent', 'institution')) OR (registration_number IS NOT NULL)),
  CONSTRAINT chk_organization_applications_company_registration_number
    CHECK (entity_type <> 'company' OR registration_number ~ '^[0-9]{12}$'),
  CONSTRAINT chk_organization_applications_review_note
    CHECK (((status <> 'rejected') OR (review_note IS NOT NULL))
           AND ((status <> 'pending') OR (review_note IS NULL))),
  CONSTRAINT chk_organization_applications_reviewed_at
    CHECK ((status <> 'pending') = (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_organization_applications_reviewed_by
    CHECK ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_organization_applications_reviewed_after_submitted
    CHECK ((reviewed_at IS NULL) OR (reviewed_at >= submitted_at))
);

-- One open submission at a time; an organization is approved once, and takes
-- no new submission after approval.
CREATE UNIQUE INDEX uq_organization_applications_one_active
  ON organization_applications (organization_id)
  WHERE status IN ('pending', 'approved');

-- =============================================================================
-- guardianship_age_out_notices (#1088)
-- Which age-out email (#721) went out for which minor guardianship, so each
-- stage is sent once. Service role only: RLS with no policies.
-- =============================================================================

CREATE TYPE guardianship_age_out_stage AS ENUM ('upcoming', 'turned_18', 'ended');

CREATE TABLE guardianship_age_out_notices (
  guardianship_id uuid NOT NULL,
  stage           guardianship_age_out_stage NOT NULL,
  sent_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT guardianship_age_out_notices_pkey PRIMARY KEY (guardianship_id, stage),
  CONSTRAINT guardianship_age_out_notices_guardianship_id_fkey FOREIGN KEY (guardianship_id)
    REFERENCES guardianships(id) ON DELETE CASCADE
);

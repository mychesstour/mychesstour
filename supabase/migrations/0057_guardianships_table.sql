-- =============================================================================
-- guardianships (#1087)
-- A guardian (parent of a minor) or helper (carer of an adult) allowed to act
-- for a player (#705). basis says why the guardian may act:
--   minor       a parent or legal guardian of someone under 18. Ends at 18
--               (#721): from the birthday the guardian can only view, and
--               after a grace period end_aged_out_minor_guardianships revokes
--               the row.
--   authorised  an adult player authorised this helper (a helper invitation,
--               player_invite) or the guardian attested it
--               (guardian_attestation).
-- Kept until either side is deleted: a guardian can't start deleting their
-- account while a guardianship is active (0058), so the cascade only removes
-- ended ones. Creating or reactivating one records the Terms the guardian
-- accepted for the player in terms_acceptances, in the same transaction.
-- =============================================================================

CREATE TYPE guardianship_relationship AS ENUM ('parent', 'legal_guardian', 'carer', 'coach', 'other');
CREATE TYPE guardianship_status AS ENUM ('active', 'revoked', 'claimed');
CREATE TYPE guardianship_authorisation_method AS ENUM ('player_invite', 'guardian_attestation');

CREATE TABLE guardianships (
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  guardian_user_id     uuid NOT NULL,
  dependent_player_id  uuid NOT NULL,
  relationship         guardianship_relationship NOT NULL,
  basis                guardianship_basis NOT NULL,
  status               guardianship_status NOT NULL DEFAULT 'active',
  authorisation_method guardianship_authorisation_method,
  created_at           timestamptz NOT NULL DEFAULT now(),
  revoked_at           timestamptz,

  CONSTRAINT guardianships_pkey PRIMARY KEY (id),
  CONSTRAINT guardianships_dependent_player_id_fkey FOREIGN KEY (dependent_player_id)
    REFERENCES players(id) ON DELETE CASCADE,
  CONSTRAINT guardianships_guardian_user_id_fkey FOREIGN KEY (guardian_user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT uq_guardianships_pair UNIQUE (guardian_user_id, dependent_player_id),
  -- A minor's guardian needs no authorisation; an adult's always records one.
  CONSTRAINT chk_guardianships_authorisation_for_basis
    CHECK ((basis = 'minor') = (authorisation_method IS NULL)),
  -- Only a parent or legal guardian acts for a child.
  CONSTRAINT chk_guardianships_minor_relationship
    CHECK ((basis <> 'minor') OR (relationship IN ('parent', 'legal_guardian'))),
  CONSTRAINT chk_guardianships_revoked_after_created
    CHECK ((revoked_at IS NULL) OR (revoked_at >= created_at)),
  CONSTRAINT chk_guardianships_revoked_at
    CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

-- One active guardianship per player, whatever the method (#1037).
CREATE UNIQUE INDEX uq_guardianships_one_active
  ON guardianships (dependent_player_id)
  WHERE status = 'active';

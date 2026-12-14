-- #992: constraints the code already keeps but the database didn't.
--
-- Found in the second #861 schema review. Every CHECK below was counted
-- against staging before it was added; none had a violator.
--
-- Two-way and shape rules
--   registrations   confirmed_at is set exactly on confirmed and withdrawn
--                   rows (a registration is only withdrawn from confirmed),
--                   and cancellation_reason travels with cancelled_at.
--   payments        a fee tier exactly on registration payments; registration
--                   and refund payments name their registration.
--   payouts         only a failed payout is superseded; a reason exactly on
--                   early payouts.
--   payouts,        settled_amount_cents exactly on paid rows (the paid-shape
--   prize_awards    CHECKs already covered one direction).
--   prize_awards    a payee or bank account comes with the reason it was
--                   chosen. One-way: both are ON DELETE SET NULL.
--   prize_returns   recorded_by only on a manually recorded return.
--   bug_reports     no filing error once the GitHub issue exists.
--   users           email_canonical is set exactly when email is.
--   invitations,    an invitation expires after it was last sent; an account
--   account_claims  claim after it was created.
--
-- One-way x_by => x_at, the rule commission_rates.cancelled_by and
-- prize_awards.withdrawn_by already had: whoever reviewed, accepted, responded,
-- published, chose or resolved is recorded only with the time it happened.
-- One-way because the *_by columns are ON DELETE SET NULL.
--
-- Values
--   users.email is stored lower-cased, and every lookup compares lower-cased
--   addresses. Supabase Auth lower-cases what handle_new_user and
--   link_claimed_account copy, but those functions don't do it themselves, so
--   set_users_email_canonical (the BEFORE INSERT / UPDATE OF email trigger
--   that already derives email_canonical) now lower-cases email first, for
--   every writer. The CHECK backs it if the trigger is ever bypassed. The 001
--   comments that said it is kept as typed are corrected.
--   player_profiles.oku_document_path sits in the user's own oku/ folder, as
--   the OKU upload service already requires (like avatar_path).
--   player_profiles.national_rating becomes smallint, like the FIDE ratings.
--   Nothing but an admin writes it, and no view or function reads it. Ratings,
--   fide_id and mcf_id are positive.
--   tournament_cancellation_requests.reason and prize_fundings.funder_name
--   can't be blank, like the reschedule reason and the funder contact name.
--   organizations.links and tournaments.restrictions are jsonb arrays;
--   tournaments.entry_fees and prizes are jsonb objects.

-- Two-way and shape rules ------------------------------------------------------

ALTER TABLE registrations
  ADD CONSTRAINT chk_registration_confirmed_shape
    CHECK ((status IN ('confirmed', 'withdrawn')) = (confirmed_at IS NOT NULL)),
  ADD CONSTRAINT chk_registration_cancellation_reason
    CHECK ((cancellation_reason IS NULL) = (cancelled_at IS NULL));

ALTER TABLE payments
  ADD CONSTRAINT chk_payment_fee_tier
    CHECK ((type = 'registration') = (fee_tier IS NOT NULL)),
  ADD CONSTRAINT chk_payment_registration_link
    CHECK (type NOT IN ('registration', 'refund') OR registration_id IS NOT NULL);

ALTER TABLE payouts
  ADD CONSTRAINT chk_payout_superseded_failed
    CHECK (superseded_by IS NULL OR status = 'failed'),
  ADD CONSTRAINT chk_payout_reason
    CHECK ((kind = 'early') = (reason IS NOT NULL)),
  ADD CONSTRAINT chk_payout_settled_amount
    CHECK ((status = 'paid') = (settled_amount_cents IS NOT NULL));

ALTER TABLE prize_awards
  ADD CONSTRAINT chk_prize_award_settled_amount
    CHECK ((status = 'paid') = (settled_amount_cents IS NOT NULL)),
  ADD CONSTRAINT chk_prize_award_payee_reason
    CHECK ((payee_user_id IS NULL AND bank_account_id IS NULL) OR payee_reason IS NOT NULL);

ALTER TABLE prize_returns
  ADD CONSTRAINT chk_prize_return_recorded_by
    CHECK (recorded_by IS NULL OR manual_reference IS NOT NULL);

ALTER TABLE bug_reports
  ADD CONSTRAINT chk_bug_report_filing_error
    CHECK (filing_error IS NULL OR github_issue_number IS NULL);

CREATE OR REPLACE FUNCTION set_users_email_canonical()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.email := lower(NEW.email);
  NEW.email_canonical := canonical_email(NEW.email);
  RETURN NEW;
END;
$$;

ALTER TABLE users
  ADD CONSTRAINT chk_users_email_canonical
    CHECK ((email IS NULL) = (email_canonical IS NULL)),
  ADD CONSTRAINT chk_users_email_lower
    CHECK (email = lower(email));

ALTER TABLE organization_invitations
  ADD CONSTRAINT chk_invitation_expires_after_sent CHECK (expires_at > last_sent_at);

ALTER TABLE helper_invitations
  ADD CONSTRAINT chk_helper_invitation_expires_after_sent CHECK (expires_at > last_sent_at);

ALTER TABLE account_claims
  ADD CONSTRAINT chk_account_claim_expires_after_created CHECK (expires_at > created_at);

-- One-way x_by => x_at ---------------------------------------------------------

ALTER TABLE organizations
  ADD CONSTRAINT chk_organization_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL),
  ADD CONSTRAINT chk_organization_agreement_accepted_by
    CHECK (agreement_accepted_by IS NULL OR agreement_accepted_at IS NOT NULL);

ALTER TABLE organization_bank_accounts
  ADD CONSTRAINT chk_bank_name_reviewed_by
    CHECK (name_reviewed_by IS NULL OR name_reviewed_at IS NOT NULL);

ALTER TABLE player_bank_accounts
  ADD CONSTRAINT chk_player_bank_name_reviewed_by
    CHECK (name_reviewed_by IS NULL OR name_reviewed_at IS NOT NULL);

ALTER TABLE player_profiles
  ADD CONSTRAINT chk_oku_reviewed_by
    CHECK (oku_reviewed_by IS NULL OR oku_reviewed_at IS NOT NULL);

ALTER TABLE organization_invitations
  ADD CONSTRAINT chk_invitation_responded_by
    CHECK (responded_by IS NULL OR responded_at IS NOT NULL);

ALTER TABLE helper_invitations
  ADD CONSTRAINT chk_helper_invitation_responded_by
    CHECK (responded_by IS NULL OR responded_at IS NOT NULL);

ALTER TABLE tournaments
  ADD CONSTRAINT chk_tournament_published_by
    CHECK (published_by IS NULL OR published_at IS NOT NULL);

ALTER TABLE tournament_cancellation_requests
  ADD CONSTRAINT chk_cancellation_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL);

ALTER TABLE tournament_reschedule_requests
  ADD CONSTRAINT chk_reschedule_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL);

ALTER TABLE tournament_reschedule_choices
  ADD CONSTRAINT chk_reschedule_choice_chosen_by
    CHECK (chosen_by IS NULL OR chosen_at IS NOT NULL);

ALTER TABLE payouts
  ADD CONSTRAINT chk_payout_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL);

ALTER TABLE prize_awards
  ADD CONSTRAINT chk_prize_award_reviewed_by
    CHECK (reviewed_by IS NULL OR reviewed_at IS NOT NULL);

ALTER TABLE chargebacks
  ADD CONSTRAINT chk_chargeback_resolved_by
    CHECK (resolved_by IS NULL OR resolved_at IS NOT NULL);

-- Values -----------------------------------------------------------------------

ALTER TABLE player_profiles
  ALTER COLUMN national_rating TYPE smallint,
  ADD CONSTRAINT chk_oku_document_path_own_folder
    CHECK (oku_document_path IS NULL
           OR oku_document_path ~ ('^users/' || user_id::text || '/oku/[^/]+$')),
  ADD CONSTRAINT chk_player_ratings_positive
    CHECK (fide_standard_rating > 0 AND fide_rapid_rating > 0
           AND fide_blitz_rating > 0 AND national_rating > 0),
  ADD CONSTRAINT chk_player_ids_positive
    CHECK (fide_id > 0 AND mcf_id > 0);

ALTER TABLE tournament_cancellation_requests
  ADD CONSTRAINT chk_cancellation_reason CHECK (btrim(reason) <> '');

ALTER TABLE prize_fundings
  ADD CONSTRAINT chk_prize_funding_funder_name CHECK (btrim(funder_name) <> '');

ALTER TABLE organizations
  ADD CONSTRAINT chk_organization_links_array
    CHECK (jsonb_typeof(links) = 'array');

ALTER TABLE tournaments
  ADD CONSTRAINT chk_tournament_restrictions_array
    CHECK (jsonb_typeof(restrictions) = 'array'),
  ADD CONSTRAINT chk_tournament_entry_fees_object
    CHECK (jsonb_typeof(entry_fees) = 'object'),
  ADD CONSTRAINT chk_tournament_prizes_object
    CHECK (jsonb_typeof(prizes) = 'object');

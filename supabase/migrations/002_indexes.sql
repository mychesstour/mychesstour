-- RBAC (permissions.key has its UNIQUE index)
CREATE INDEX idx_role_permissions_permission ON role_permissions (permission_id);
CREATE INDEX idx_user_global_roles_role ON user_global_roles (role_id);

-- Users (partial unique: allows email reuse after soft delete)
CREATE UNIQUE INDEX idx_users_email_active ON users (email) WHERE deleted_at IS NULL;
-- One account per mailbox (#286): email_canonical is what an address delivers to.
CREATE UNIQUE INDEX idx_users_email_canonical_active
  ON users (email_canonical)
  WHERE deleted_at IS NULL;

-- Player profiles: one per FIDE ID and one per MCF ID (#781). Partial, so any
-- number of profiles can leave the ID empty. PATCH /api/v1/profile and PATCH
-- /api/v1/me/dependents/[id] check for a taken ID first and map a 23505 from
-- these (two saves racing) to a 409.
CREATE UNIQUE INDEX player_profiles_fide_id_key
  ON player_profiles (fide_id)
  WHERE fide_id IS NOT NULL;
CREATE UNIQUE INDEX player_profiles_mcf_id_key
  ON player_profiles (mcf_id)
  WHERE mcf_id IS NOT NULL;

-- Guardianships
CREATE INDEX idx_guardianships_dependent ON guardianships (dependent_player_id);
-- A player has at most one active helper (#867): an active guardianship over
-- them with authorisation_method 'player_invite'. Guardianships
-- established another way don't count. accept_helper_invitation checks first
-- (PLAYER_HAS_HELPER); this catches anything that gets past it.
CREATE UNIQUE INDEX uq_guardianships_one_active_helper
  ON guardianships (dependent_player_id)
  WHERE status = 'active' AND authorisation_method = 'player_invite';

-- Helper invitations: one pending invitation per player and address; the
-- player's page lists theirs, newest first.
CREATE UNIQUE INDEX idx_helper_invitations_pending
  ON helper_invitations (player_user_id, email)
  WHERE status = 'pending';
CREATE INDEX idx_helper_invitations_player
  ON helper_invitations (player_user_id, created_at DESC);

-- Account claims: at most one pending handover per dependent.
CREATE UNIQUE INDEX uq_account_claims_one_pending
  ON account_claims (dependent_player_id)
  WHERE status = 'pending';
CREATE INDEX idx_account_claims_guardian ON account_claims (guardian_user_id);

-- Organizations (case-insensitive unique name among approved, non-deleted
-- orgs). Pending and rejected applications may share a name (#582); approving
-- one whose name is taken fails here.
CREATE UNIQUE INDEX idx_organizations_name_active ON organizations (lower(name))
  WHERE deleted_at IS NULL AND approval_status = 'approved';
CREATE INDEX idx_org_application_events_org
  ON organization_application_events (organization_id, created_at);

-- Organization bank accounts
-- Exactly one active account per org. Changing details = deactivate + insert a
-- fresh 'pending' row, which is what forces re-verification.
CREATE UNIQUE INDEX uniq_active_bank_account_per_org
  ON organization_bank_accounts (organization_id) WHERE is_active;

-- Anti-fraud: one bank account cannot be the active payout destination for two
-- organizations (payout redirection).
CREATE UNIQUE INDEX uniq_active_bank_destination
  ON organization_bank_accounts (bank_code, account_number) WHERE is_active;

-- Correlation fallback. NON-unique on purpose: CHIP may return the same
-- bank_account_id for an identical (account_number, bank_code) pair under a
-- different reference. Correlation goes via `reference` (our uuid) first.
CREATE INDEX idx_bank_accounts_chip_id ON organization_bank_accounts (chip_bank_account_id)
  WHERE chip_bank_account_id IS NOT NULL;

-- Player bank accounts. One active account per player, as for organizations.
-- Deliberately NO destination-uniqueness index like uniq_active_bank_destination:
-- junior players' prizes routinely go to a parent's account, so siblings can
-- legitimately share one.
CREATE UNIQUE INDEX uniq_active_bank_account_per_player
  ON player_bank_accounts (player_id) WHERE is_active;
CREATE INDEX idx_player_bank_accounts_chip_id ON player_bank_accounts (chip_bank_account_id)
  WHERE chip_bank_account_id IS NOT NULL;

-- Sensitive data consents: a user's current position for a category is their
-- newest row, read by has_sensitive_data_consent on every bank-detail save and
-- OKU upload.
CREATE INDEX idx_sensitive_data_consents_latest
  ON sensitive_data_consents (player_id, category, id DESC);

-- Organization documents (fetched as a set per application/organization)
CREATE INDEX idx_org_documents_org ON organization_documents (organization_id);

-- Organization memberships
CREATE INDEX idx_org_memberships_user ON organization_memberships (user_id);

-- Organization invitations: one pending invitation per address per organization
-- (the upsert in create_organization_invitation targets this index), and the
-- members page lists an organization's pending ones.
CREATE UNIQUE INDEX uq_org_invitations_pending
  ON organization_invitations (organization_id, email)
  WHERE status = 'pending';
-- "My invitations" (pending_organization_invitations_for_user, 003) finds the
-- pending ones sent to any address that reaches the user's mailbox (#961).
CREATE INDEX idx_organization_invitations_pending_canonical
  ON organization_invitations (canonical_email(email))
  WHERE status = 'pending';

-- Tournaments
CREATE INDEX idx_tournaments_status_start ON tournaments (status, start_date);
-- The archive (#620) lists published tournaments newest end first.
CREATE INDEX idx_tournaments_published_end_desc
  ON tournaments (end_date DESC, id)
  WHERE status = 'published';
CREATE INDEX idx_tournaments_organizer ON tournaments (organization_id);
-- The payout sweep filters on end_date; only (status, start_date) is indexed above.
CREATE INDEX idx_tournaments_status_end ON tournaments (status, end_date);
-- "Which tournaments nominate this organization?" (pending-nomination panel).
CREATE INDEX idx_tournaments_beneficiary ON tournaments (beneficiary_organization_id)
  WHERE beneficiary_organization_id IS NOT NULL;
-- Public URL slug. NULLs allowed (drafts have no slug); also serves slug lookups.
CREATE UNIQUE INDEX tournaments_slug_key ON tournaments (slug);

-- Registrations
CREATE INDEX idx_registrations_player ON registrations (player_id);
CREATE INDEX idx_registrations_tournament_status ON registrations (tournament_id, status);

-- Tournament cancellation requests
-- At most one live (pending) request per tournament; a rejected request may be
-- re-filed. The API relies on this unique violation (23505) to reject duplicates.
CREATE UNIQUE INDEX uniq_pending_cancellation_per_tournament
  ON tournament_cancellation_requests (tournament_id)
  WHERE status = 'pending';
CREATE INDEX idx_cancellation_requests_status ON tournament_cancellation_requests (status, created_at);

-- Tournament reschedule requests (#592): one pending request per tournament,
-- like cancellations.
CREATE UNIQUE INDEX uniq_pending_reschedule_per_tournament
  ON tournament_reschedule_requests (tournament_id)
  WHERE status = 'pending';
CREATE INDEX idx_reschedule_requests_status ON tournament_reschedule_requests (status, created_at);
CREATE INDEX idx_reschedule_requests_tournament ON tournament_reschedule_requests (tournament_id, created_at);
CREATE INDEX idx_reschedule_choices_registration ON tournament_reschedule_choices (registration_id);

-- Commission schedule: the latest uncancelled change at a moment.
CREATE INDEX idx_commission_rates_effective
  ON commission_rates (effective_at DESC, created_at DESC)
  WHERE cancelled_at IS NULL;

-- Audit logs
CREATE INDEX idx_audit_logs_table_record ON audit_logs (table_name, record_id);
CREATE INDEX idx_audit_logs_org ON audit_logs (organization_id) WHERE organization_id IS NOT NULL;
CREATE INDEX idx_audit_logs_changed_by ON audit_logs (changed_by) WHERE changed_by IS NOT NULL;
CREATE INDEX idx_audit_logs_created_at ON audit_logs (created_at);
-- prune_audit_logs deletes per table, oldest first.
CREATE INDEX idx_audit_logs_table_created ON audit_logs (table_name, created_at);

-- Checkout attempts: one attempt per CHIP purchase id (webhook correlation).
CREATE UNIQUE INDEX idx_checkout_attempts_chip_purchase ON checkout_attempts (chip_purchase_id)
  WHERE chip_purchase_id IS NOT NULL;
CREATE INDEX idx_checkout_attempts_tournament_status ON checkout_attempts (tournament_id, status);
CREATE INDEX idx_checkout_attempts_payer ON checkout_attempts (payer_user_id);

-- Payments
CREATE INDEX idx_payments_registration ON payments (registration_id);
CREATE INDEX idx_payments_checkout_attempt ON payments (checkout_attempt_id)
  WHERE checkout_attempt_id IS NOT NULL;
CREATE INDEX idx_payments_payout_summary ON payments (tournament_id, organization_id, type)
  INCLUDE (gross_amount_cents)
  WHERE status = 'paid'
  AND type IN ('registration', 'player_prize', 'prize_funding', 'prize_return', 'refund', 'organizer_payout');
CREATE INDEX idx_payments_chargeback ON payments (chargeback_id) WHERE chargeback_id IS NOT NULL;

-- At most one paid refund per registration. Defence-in-depth alongside
-- settle_refund's row lock and processed_at check: even if two settlement
-- paths (sync response + webhook) race, only one refund payment row can land.
-- refunds.chip_refund_id is not unique: record_out_of_band_refund gives one
-- CHIP refund id to every line of a purchase (#989).
CREATE UNIQUE INDEX uniq_paid_refund_per_registration ON payments (registration_id)
  WHERE type = 'refund' AND status = 'paid';

-- Refunds
-- A registration is refunded at most once (#989). Refund creation
-- (review_tournament_cancellation, choose_reschedule_option) relies on
-- ON CONFLICT against this index to stay idempotent. A unique index rather than
-- a UNIQUE constraint, so PostgREST keeps embedding refunds under a
-- registration as an array.
CREATE UNIQUE INDEX uniq_refund_per_registration ON refunds (registration_id);
-- For the webhook correlation and the already-recorded check. Not unique: see
-- uniq_paid_refund_per_registration above.
CREATE INDEX idx_refunds_chip_refund_id ON refunds (chip_refund_id) WHERE chip_refund_id IS NOT NULL;

-- Payouts
CREATE UNIQUE INDEX uniq_payouts_chip_send_instruction
  ON payouts (chip_send_instruction_id) WHERE chip_send_instruction_id IS NOT NULL;

-- MAX 2 EARLY REQUESTS PER TOURNAMENT. A partial unique index can't express
-- "at most 2", so the cap is carried by request_seq (1|2, CHECKed on the table)
-- which request_early_payout assigns under a tournament-row lock; this index is
-- the last line of defence, exactly like uniq_refund_per_registration.
--
-- Only a request that is awaiting review, in flight or paid holds its slot. A
-- rejected one never moved money, and a failed one moved none either, so both
-- fall out and the next request reuses the seq. A failed row falls out on its
-- status, not on superseded_by: it can only be linked to its retry after the
-- retry is inserted, and the insert would already have collided with it (a
-- partial unique index cannot be deferred). A superseded payout that CHIP later
-- reports paid (#1004) shares its request_seq with the retry, which holds the
-- slot, so superseded rows fall out too.
CREATE UNIQUE INDEX uniq_early_payout_seq_per_tournament
  ON payouts (tournament_id, request_seq)
  WHERE kind = 'early' AND approval <> 'rejected' AND status <> 'failed' AND superseded_by IS NULL;

CREATE UNIQUE INDEX uniq_live_early_payout_per_tournament
  ON payouts (tournament_id)
  WHERE kind = 'early' AND approval <> 'rejected' AND status IN ('pending', 'processing');

-- queue_payout relies on ON CONFLICT against this to stay idempotent. Only a
-- payout in progress counts (#915): a tournament may have any number of
-- automatic payouts over time, so whatever is still owed after a paid one (a
-- registration that settled later, part paid by hand) is topped up by the next
-- daily run, but never two at once.
CREATE UNIQUE INDEX uniq_automatic_payout_per_tournament
  ON payouts (tournament_id) WHERE kind = 'automatic' AND status IN ('pending', 'processing');

CREATE INDEX idx_payouts_org_status       ON payouts (organization_id, status, created_at);
CREATE INDEX idx_payouts_recipient_status ON payouts (recipient_organization_id, status, created_at);
CREATE INDEX idx_payouts_pending_review   ON payouts (created_at) WHERE approval = 'pending';
CREATE INDEX idx_payouts_in_flight        ON payouts (status, updated_at) WHERE status = 'processing';

-- Prize fundings
-- One CHIP purchase per contribution, so webhook correlation can't fan out.
CREATE UNIQUE INDEX uniq_prize_fundings_chip_purchase
  ON prize_fundings (chip_purchase_id) WHERE chip_purchase_id IS NOT NULL;
CREATE INDEX idx_prize_fundings_tournament ON prize_fundings (tournament_id, created_at);
-- Open requests still waiting for their CHIP purchase (a gateway failure at
-- publish), which the daily run retries.
CREATE INDEX idx_prize_fundings_unlinked
  ON prize_fundings (created_at)
  WHERE status = 'pending' AND cancelled_at IS NULL AND checkout_url IS NULL;

-- Prize returns (#610)
CREATE INDEX idx_prize_returns_tournament ON prize_returns (tournament_id);
CREATE INDEX idx_prize_returns_funding ON prize_returns (prize_funding_id);
CREATE INDEX idx_prize_returns_open ON prize_returns (queued_at) WHERE processed_at IS NULL;
CREATE UNIQUE INDEX uniq_prize_return_chip_refund ON prize_returns (chip_refund_id)
  WHERE chip_refund_id IS NOT NULL;

-- Chargebacks (#916)
CREATE INDEX idx_chargebacks_tournament ON chargebacks (tournament_id);
CREATE INDEX idx_chargebacks_purchase ON chargebacks (chip_purchase_id);

-- Prize awards
CREATE UNIQUE INDEX uniq_prize_awards_chip_send_instruction
  ON prize_awards (chip_send_instruction_id) WHERE chip_send_instruction_id IS NOT NULL;
-- The same winner can't hold the same prize twice. A tie splits a prize between
-- DIFFERENT players, which this allows; enter_prize_award caps the split at the
-- declared amount. Rejected and failed awards fall out, so the winner can be
-- entered again.
CREATE UNIQUE INDEX uniq_live_prize_award
  ON prize_awards (tournament_id, category, COALESCE(place, ''), player_id)
  WHERE approval <> 'rejected' AND status <> 'failed';
CREATE INDEX idx_prize_awards_tournament     ON prize_awards (tournament_id, created_at);
CREATE INDEX idx_prize_awards_player         ON prize_awards (player_id);
CREATE INDEX idx_prize_awards_pending_review ON prize_awards (created_at) WHERE approval = 'pending';
CREATE INDEX idx_prize_awards_in_flight      ON prize_awards (status, updated_at) WHERE status = 'processing';

-- Tournament winners (#831). A tie puts DIFFERENT players on one prize, which
-- this allows.
CREATE UNIQUE INDEX uniq_tournament_winner
  ON tournament_winners (tournament_id, category, COALESCE(place, ''), player_id);
CREATE INDEX idx_tournament_winners_player ON tournament_winners (player_id);

-- Bug reports
CREATE INDEX idx_bug_reports_user ON bug_reports (user_id) WHERE user_id IS NOT NULL;
-- Reports GitHub never accepted, for support to file by hand.
CREATE INDEX idx_bug_reports_unfiled ON bug_reports (created_at) WHERE github_issue_number IS NULL;

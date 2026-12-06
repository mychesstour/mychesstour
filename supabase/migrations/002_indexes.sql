-- RBAC
CREATE INDEX idx_permissions_key ON permissions (key);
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
CREATE INDEX idx_guardianships_dependent ON guardianships (dependent_user_id);
CREATE INDEX idx_guardianships_guardian_active
  ON guardianships (guardian_user_id)
  WHERE status = 'active';
-- A player has at most one active helper (#867): an active guardianship over
-- their own account with authorisation_method 'player_invite'. Guardianships
-- established another way don't count. accept_helper_invitation checks first
-- (PLAYER_HAS_HELPER); this catches anything that gets past it.
CREATE UNIQUE INDEX uq_guardianships_one_active_helper
  ON guardianships (dependent_user_id)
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
  ON account_claims (dependent_user_id)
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
  ON player_bank_accounts (user_id) WHERE is_active;
CREATE INDEX idx_player_bank_accounts_chip_id ON player_bank_accounts (chip_bank_account_id)
  WHERE chip_bank_account_id IS NOT NULL;

-- Sensitive data consents: a user's current position for a category is their
-- newest row, read by has_sensitive_data_consent on every bank-detail save and
-- OKU upload.
CREATE INDEX idx_sensitive_data_consents_latest
  ON sensitive_data_consents (user_id, category, id DESC);
CREATE INDEX idx_sensitive_data_consents_granted_by
  ON sensitive_data_consents (granted_by)
  WHERE granted_by IS NOT NULL;

-- Organization documents (fetched as a set per application/organization)
CREATE INDEX idx_org_documents_org ON organization_documents (organization_id);

-- Organization memberships
CREATE INDEX idx_org_memberships_user ON organization_memberships (user_id);
CREATE INDEX idx_org_memberships_role ON organization_memberships (role_id);

-- Organization invitations: one pending invitation per address per organization
-- (the upsert in create_organization_invitation targets this index), and the
-- members page lists an organization's pending ones.
CREATE UNIQUE INDEX uq_org_invitations_pending
  ON organization_invitations (organization_id, email)
  WHERE status = 'pending';

-- Tournaments
CREATE INDEX idx_tournaments_status_start ON tournaments (status, start_date);
CREATE INDEX idx_tournaments_organizer ON tournaments (organization_id);
-- The payout sweep filters on end_date; only (status, start_date) is indexed above.
CREATE INDEX idx_tournaments_status_end ON tournaments (status, end_date);
-- "Which tournaments nominate this organization?" (pending-nomination panel).
CREATE INDEX idx_tournaments_beneficiary ON tournaments (beneficiary_organization_id)
  WHERE beneficiary_organization_id IS NOT NULL;
-- Public URL slug. NULLs allowed (drafts have no slug); also serves slug lookups.
CREATE UNIQUE INDEX tournaments_slug_key ON tournaments (slug);

-- Registrations
CREATE INDEX idx_registrations_user ON registrations (user_id);
CREATE INDEX idx_registrations_tournament_status ON registrations (tournament_id, status);
CREATE INDEX idx_registrations_registered_by
  ON registrations (registered_by)
  WHERE registered_by IS NOT NULL;

-- Tournament cancellation requests
-- At most one live (pending) request per tournament; a rejected request may be
-- re-filed. The API relies on this unique violation (23505) to reject duplicates.
CREATE UNIQUE INDEX uniq_pending_cancellation_per_tournament
  ON tournament_cancellation_requests (tournament_id)
  WHERE status = 'pending';
CREATE INDEX idx_cancellation_requests_status ON tournament_cancellation_requests (status, created_at);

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
-- Unique so one CHIP purchase id maps to at most one payment row (webhook
-- correlation can't fan out). NULLs allowed: registration rows never carry one
-- (their purchase is on checkout_attempts), and refunds and payouts have none
-- until CHIP answers.
CREATE UNIQUE INDEX idx_payments_chip_transaction ON payments (chip_transaction_id)
  WHERE chip_transaction_id IS NOT NULL;
CREATE INDEX idx_payments_registration ON payments (registration_id);
CREATE INDEX idx_payments_checkout_attempt ON payments (checkout_attempt_id)
  WHERE checkout_attempt_id IS NOT NULL;
CREATE INDEX idx_payments_payout_summary ON payments (tournament_id, organization_id, type)
  INCLUDE (gross_amount_cents)
  WHERE status = 'paid'
  AND type IN ('registration', 'player_prize', 'prize_funding', 'refund', 'organizer_payout');

-- At most one paid refund per registration. Defence-in-depth alongside the
-- unique chip_transaction_id index: even if two settlement paths (sync response
-- + webhook) race, only one refund payment row can land.
CREATE UNIQUE INDEX uniq_paid_refund_per_registration ON payments (registration_id)
  WHERE type = 'refund' AND status = 'paid';

-- Refunds
-- At most one live (non-rejected) refund per registration. Refund creation on
-- tournament cancellation (review_tournament_cancellation) relies on ON CONFLICT
-- against this index to stay idempotent; a rejected refund may be re-created.
CREATE UNIQUE INDEX uniq_active_refund_per_registration ON refunds (registration_id)
  WHERE status <> 'rejected';

-- Payouts
CREATE UNIQUE INDEX uniq_payouts_chip_send_instruction
  ON payouts (chip_send_instruction_id) WHERE chip_send_instruction_id IS NOT NULL;

-- MAX 2 EARLY REQUESTS PER TOURNAMENT. A partial unique index can't express
-- "at most 2", so the cap is carried by request_seq (1|2, CHECKed on the table)
-- which request_early_payout assigns under a tournament-row lock; this index is
-- the last line of defence, exactly like uniq_active_refund_per_registration.
--
-- Only a request that is awaiting review, in flight or paid holds its slot. A
-- rejected one never moved money, and a failed one moved none either, so both
-- fall out and the next request reuses the seq. This is deliberately NOT keyed on
-- superseded_by: the failed row can only be linked to its retry after the retry
-- is inserted, and the insert would already have collided with it (a partial
-- unique index cannot be deferred).
CREATE UNIQUE INDEX uniq_early_payout_seq_per_tournament
  ON payouts (tournament_id, request_seq)
  WHERE kind = 'early' AND approval <> 'rejected' AND status <> 'failed';

CREATE UNIQUE INDEX uniq_live_early_payout_per_tournament
  ON payouts (tournament_id)
  WHERE kind = 'early' AND approval <> 'rejected' AND status IN ('pending', 'processing');

-- queue_payout relies on ON CONFLICT against this to stay idempotent. A failed
-- automatic payout falls out of the index, so it can be re-queued as a new row.
CREATE UNIQUE INDEX uniq_automatic_payout_per_tournament
  ON payouts (tournament_id) WHERE kind = 'automatic' AND status <> 'failed';

CREATE INDEX idx_payouts_org_status       ON payouts (organization_id, status, created_at);
CREATE INDEX idx_payouts_recipient_status ON payouts (recipient_organization_id, status, created_at);
CREATE INDEX idx_payouts_pending_review   ON payouts (requested_at) WHERE approval = 'pending';
CREATE INDEX idx_payouts_in_flight        ON payouts (status, updated_at) WHERE status = 'processing';

-- Prize fundings
-- One CHIP purchase per contribution, so webhook correlation can't fan out.
CREATE UNIQUE INDEX uniq_prize_fundings_chip_transaction
  ON prize_fundings (chip_transaction_id) WHERE chip_transaction_id IS NOT NULL;
CREATE INDEX idx_prize_fundings_tournament ON prize_fundings (tournament_id, created_at);
-- Open requests still waiting for their CHIP purchase (a gateway failure at
-- publish), which the daily run retries.
CREATE INDEX idx_prize_fundings_unlinked
  ON prize_fundings (created_at)
  WHERE status = 'pending' AND cancelled_at IS NULL AND checkout_url IS NULL;

-- Prize funder contacts: one per funder name per tournament, matched the way
-- reconcile_prize_funding_requests matches the prizes document.
CREATE UNIQUE INDEX uniq_prize_funder_contact
  ON prize_funder_contacts (tournament_id, lower(btrim(funder_name)));

-- Prize awards
CREATE UNIQUE INDEX uniq_prize_awards_chip_send_instruction
  ON prize_awards (chip_send_instruction_id) WHERE chip_send_instruction_id IS NOT NULL;
-- The same winner can't hold the same prize twice. A tie splits a prize between
-- DIFFERENT players, which this allows; enter_prize_award caps the split at the
-- declared amount. Rejected and failed awards fall out, so the winner can be
-- entered again.
CREATE UNIQUE INDEX uniq_live_prize_award
  ON prize_awards (tournament_id, category, COALESCE(place, ''), user_id)
  WHERE approval <> 'rejected' AND status <> 'failed';
CREATE INDEX idx_prize_awards_tournament     ON prize_awards (tournament_id, entered_at);
CREATE INDEX idx_prize_awards_user           ON prize_awards (user_id);
CREATE INDEX idx_prize_awards_pending_review ON prize_awards (entered_at) WHERE approval = 'pending';
CREATE INDEX idx_prize_awards_in_flight      ON prize_awards (status, updated_at) WHERE status = 'processing';

-- Bug reports
CREATE INDEX idx_bug_reports_user ON bug_reports (user_id) WHERE user_id IS NOT NULL;
-- Reports GitHub never accepted, for support to file by hand.
CREATE INDEX idx_bug_reports_unfiled ON bug_reports (created_at) WHERE github_issue_number IS NULL;

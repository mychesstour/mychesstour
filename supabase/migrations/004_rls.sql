-- =============================================
-- ENABLE RLS
-- =============================================
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_global_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournaments ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_cancellation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sensitive_data_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE prize_fundings ENABLE ROW LEVEL SECURITY;
ALTER TABLE prize_funder_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE prize_awards ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE bug_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_application_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_registered_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardianships ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardianship_age_out_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE helper_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_schedule_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_reschedule_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_reschedule_choices ENABLE ROW LEVEL SECURITY;
ALTER TABLE prize_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE chargebacks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_winners ENABLE ROW LEVEL SECURITY;
ALTER TABLE winner_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_document_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE fide_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcf_ratings ENABLE ROW LEVEL SECURITY;

-- =============================================
-- NO CLIENT WRITES (#951)
-- Clients can't write to any public table. Every write goes through the
-- service-role client (API routes and the SECURITY DEFINER functions in 003
-- and 006), and browser code only touches Storage. The client roles keep
-- SELECT, and RLS decides which rows they read; the default privileges do the
-- same for any table created later. There are no client INSERT, UPDATE or
-- DELETE policies, and platform-admin policies are SELECT only: admin writes
-- go through routes and functions, which check permissions and set the audit
-- context. supabase/tests/table_privileges.sql fails if a client role holds a
-- write privilege on any public table or view, or if a client write policy
-- appears.
--
-- The REVOKE UPDATE, INSERT, DELETE statements on individual tables below
-- predate this and record why each of those tables must never take a client
-- write.
-- =============================================
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLES FROM anon, authenticated;

-- =============================================
-- RBAC REFERENCE TABLES (read-only for all authenticated, admins included)
-- =============================================
CREATE POLICY "Anyone can read roles"
ON roles FOR SELECT
TO authenticated
USING (true);

CREATE POLICY "Anyone can read permissions"
ON permissions FOR SELECT
TO authenticated
USING (true);

CREATE POLICY "Anyone can read role_permissions"
ON role_permissions FOR SELECT
TO authenticated
USING (true);

-- =============================================
-- USER GLOBAL ROLES
-- =============================================
-- SELF-ONLY BY DESIGN. Must never become can_act_for(): acting on someone's
-- behalf must not expose or confer their platform-admin role.
CREATE POLICY "Users can view own global roles"
ON user_global_roles FOR SELECT
USING (app_user_id() = user_id);

CREATE POLICY "Platform admins can view global roles"
ON user_global_roles FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- USERS
-- =============================================
-- SELF-ONLY BY DESIGN. The account record itself (email, verification)
-- belongs to the login that owns it, not to anyone acting on its behalf.
-- Acting for a player goes through player_profiles.
CREATE POLICY "Users can view own profile"
ON users FOR SELECT
USING (app_user_id() = id);

-- DELIBERATELY NO CLIENT UPDATE POLICY.
--
-- There used to be a blanket "Users can update own profile" UPDATE policy here
-- with USING (app_user_id() = id) and no column restriction. Postgres reuses the
-- USING expression as the WITH CHECK when none is given, and app_user_id() is
-- STABLE (so it resolves against the pre-update snapshot) — which meant the
-- check only ever verified that `id` was unchanged. Every other column was
-- freely writable by anyone holding that user's JWT, straight through PostgREST:
--
--   PATCH /rest/v1/users?id=eq.<self>  {"terms_version": ...}   -> rewrites
--     the record of what the user agreed to.
--
-- No application code needs the policy: every write to `users` in the codebase
-- goes through the service-role client (signup, verification, profile PATCH,
-- rollback), which bypasses RLS. Removing the capability is therefore strictly
-- safer than trying to constrain it column by column.
REVOKE UPDATE, INSERT, DELETE ON users FROM anon, authenticated;

CREATE POLICY "Platform admins can view all users"
ON users FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- PLAYER PROFILES
-- =============================================
-- can_act_for(): the player, or a guardian or helper acting for them (#705).
-- Its argument is a player id; the caller is still app_user_id().
CREATE POLICY "Players can view own profile"
ON player_profiles FOR SELECT
USING (can_act_for(id));

-- Org members can view player profiles (for participant lists)
CREATE POLICY "Org members can view player profiles"
ON player_profiles FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM organization_memberships WHERE user_id = app_user_id()
  )
);

CREATE POLICY "Platform admins can view player profiles"
ON player_profiles FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- FIDE AND MCF RATINGS (#1005)
-- Public data: anyone may read, only the service role writes. The
-- current_fide_ratings / current_mcf_ratings views are security_invoker, so
-- these policies apply through them too.
-- =============================================
CREATE POLICY "Anyone can view FIDE ratings"
ON fide_ratings FOR SELECT
USING (true);

CREATE POLICY "Anyone can view MCF ratings"
ON mcf_ratings FOR SELECT
USING (true);

-- =============================================
-- ORGANIZATIONS
-- =============================================
CREATE POLICY "Public can view approved organizations"
ON organizations FOR SELECT
USING (approval_status = 'approved');

-- Org members can view their own org (even if pending/rejected)
CREATE POLICY "Members can view own org"
ON organizations FOR SELECT
USING (is_org_member(id));

CREATE POLICY "Platform admins can view organizations"
ON organizations FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- ORGANIZATION BANK ACCOUNTS
-- Payout destination. Deliberately NO general org-member SELECT: a `member` or
-- `admin` of an organization has no business reading where its money goes, and
-- the last-4 an organizer needs to recognise their own account is served by the
-- API, not by table access.
-- =============================================
CREATE POLICY "Org bank managers can view own bank accounts"
ON organization_bank_accounts FOR SELECT
USING (has_org_permission(organization_id, 'bank_account.manage'));

CREATE POLICY "Platform admins can view bank accounts"
ON organization_bank_accounts FOR SELECT
USING (has_global_permission('platform.manage'));

-- Following the `users` precedent above: no client write capability at all.
-- Every write goes through set_organization_bank_account (which supersedes
-- rather than updates, so verification can't go stale) or the service role. A
-- column-scoped UPDATE policy could not express that rule, and a blanket one
-- would let a JWT holder set status='verified' on their own row.
REVOKE UPDATE, INSERT, DELETE ON organization_bank_accounts FROM anon, authenticated;

-- =============================================
-- ORGANIZATION DOCUMENTS (KYB)
-- Paths into a private bucket, so reading a row is close to reading the file.
-- =============================================
CREATE POLICY "Org managers can view own documents"
ON organization_documents FOR SELECT
USING (has_org_permission(organization_id, 'org.manage'));

CREATE POLICY "Platform admins can view org documents"
ON organization_documents FOR SELECT
USING (has_global_permission('platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON organization_documents FROM anon, authenticated;

-- =============================================
-- ORGANIZATION MEMBERSHIPS
-- =============================================

-- Members can view all members of their own org
-- Uses is_org_member() (SECURITY DEFINER) to avoid infinite recursion
CREATE POLICY "Members can view org memberships"
ON organization_memberships FOR SELECT
USING (is_org_member(organization_id));

CREATE POLICY "Platform admins can view memberships"
ON organization_memberships FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- ORGANIZATION INVITATIONS
-- Server-only. No policies, and no client privileges at all: a row carries the
-- invitee's address and the hash of a live token, and every read and write goes
-- through the API (service role) and the functions in 003.
-- =============================================
REVOKE ALL ON organization_invitations FROM anon, authenticated;

-- =============================================
-- ORGANIZATION APPLICATION EVENTS / REGISTERED NAMES
-- Server-only, like invitations. An individual organizer's registered name is
-- their legal name: personal data, not public record.
-- =============================================
REVOKE ALL ON organization_application_events FROM anon, authenticated;
REVOKE ALL ON organization_registered_names FROM anon, authenticated;

-- Document holds (#669): service role only.
REVOKE ALL ON organization_document_holds FROM anon, authenticated;

-- =============================================
-- TOURNAMENTS
-- =============================================
CREATE POLICY "Public can view published tournaments"
ON tournaments FOR SELECT
USING (status = 'published');

-- Org members with tournament.view can see drafts
CREATE POLICY "Org members can view own tournaments"
ON tournaments FOR SELECT
USING (has_org_permission(organization_id, 'tournament.view'));

CREATE POLICY "Platform admins can view tournaments"
ON tournaments FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- REGISTRATIONS
-- =============================================
-- registrations.player_id is the PARTICIPANT. can_act_for() widens these to a
-- guardian or helper acting for them.
CREATE POLICY "Players can view own registrations"
ON registrations FOR SELECT
USING (can_act_for(player_id));

-- No client write capability, following the `users` and
-- organization_bank_accounts precedent. `status` and `current_payment_id` ARE
-- the payment state: an INSERT or UPDATE policy scoped only on can_act_for()
-- let a JWT holder write
--   POST  /rest/v1/registrations  {"player_id": <self>, "tournament_id": …, "status": "confirmed"}
--   PATCH /rest/v1/registrations?id=eq.<own>  {"status": "confirmed"}
-- and hold a confirmed seat without paying. A column-scoped policy cannot
-- express the state machine (pending_payment -> confirmed only on a paid,
-- current attempt), so the capability is removed outright.
--
-- No application code needs it: every write goes through the SECURITY DEFINER
-- functions in 006_payment_functions.sql (start_checkout,
-- settle_checkout_attempt, expire_stale_pending_payments), all service-role
-- only. supabase/tests/registration_writes.sql checks this.
REVOKE UPDATE, INSERT, DELETE ON registrations FROM anon, authenticated;

-- Org members with registration.view can see their tournament's registrations
CREATE POLICY "Org members can view tournament registrations"
ON registrations FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = registrations.tournament_id
      AND has_org_permission(t.organization_id, 'registration.view')
  )
);

CREATE POLICY "Platform admins can view registrations"
ON registrations FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- PAYMENTS
-- Note: creation and status updates happen server-side
-- via service_role key through API routes and Chip webhooks.
-- =============================================
-- payments.user_id is an account (the payer of an entry, the payee of a
-- prize). Its holder sees the row, and so does anyone acting for the player
-- that account belongs to.
CREATE POLICY "Players can view own payments"
ON payments FOR SELECT
USING (
  user_id = app_user_id()
  OR can_act_for((SELECT pp.id FROM player_profiles pp WHERE pp.user_id = payments.user_id))
);

-- Org members with payment.view can see their tournament's payments
CREATE POLICY "Org members can view tournament payments"
ON payments FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = payments.tournament_id
      AND has_org_permission(t.organization_id, 'payment.view')
  )
);

CREATE POLICY "Platform admins can view payments"
ON payments FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- CHECKOUT ATTEMPTS
-- Same readers as payments: the payer (and whoever acts for them), the
-- organising org's payment viewers, and platform admins. Writes go through the
-- service role only.
-- =============================================
CREATE POLICY "Payers can view own checkout attempts"
ON checkout_attempts FOR SELECT
USING (
  payer_user_id = app_user_id()
  OR can_act_for((SELECT pp.id FROM player_profiles pp
                  WHERE pp.user_id = checkout_attempts.payer_user_id))
);

CREATE POLICY "Org members can view tournament checkout attempts"
ON checkout_attempts FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = checkout_attempts.tournament_id
      AND has_org_permission(t.organization_id, 'payment.view')
  )
);

CREATE POLICY "Platform admins can view checkout attempts"
ON checkout_attempts FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- REFUNDS
-- =============================================
-- A player sees the refunds against their own registrations. This scopes on the
-- registration's owner, not on requested_by: a cancellation refund is requested
-- by the reviewing admin, so a requested_by policy hid it from the very player
-- it pays (#511).
CREATE POLICY "Players can view refunds of own registrations"
ON refunds FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.id = refunds.registration_id
      AND can_act_for(r.player_id)
  )
);

-- No client write capability, as for registrations above. The INSERT policy
-- that used to sit here checked only can_act_for(requested_by): not that the
-- registration was the caller's, and not refund_amount_cents, status or
-- processed_at. A JWT holder could therefore
--   * pre-insert a live refund on their own registration with any amount; when
--     the tournament is cancelled, review_tournament_cancellation's
--     ON CONFLICT DO NOTHING keeps that row, and the refund job refunds that
--     row's inflated amount, or
--   * insert a near-zero live refund on ANOTHER player's registration, which
--     the one-refund-per-registration index then lets stand in place of their
--     real cancellation refund.
--
-- No application code needs it: refunds are created by
-- review_tournament_cancellation and settled by settle_refund, both
-- service-role only. A player-initiated refund request, if it is ever built,
-- belongs behind an API route. supabase/tests/refund_writes.sql checks this.
REVOKE UPDATE, INSERT, DELETE ON refunds FROM anon, authenticated;

-- Org members with refund.manage can view/manage refunds for their tournaments
CREATE POLICY "Org refund managers can view tournament refunds"
ON refunds FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM registrations r
    JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.id = refunds.registration_id
      AND has_org_permission(t.organization_id, 'refund.manage')
  )
);

CREATE POLICY "Platform admins can view refunds"
ON refunds FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- PAYOUTS
-- =============================================
-- Either side of the payout may read it: a beneficiary must be able to see money
-- coming to them, and the organizing org stays liable for it.
CREATE POLICY "Org payout viewers can view payouts"
ON payouts FOR SELECT
USING (
  has_org_permission(organization_id, 'payout.view')
  OR has_org_permission(recipient_organization_id, 'payout.view')
);

CREATE POLICY "Platform admins can view payouts"
ON payouts FOR SELECT
USING (has_global_permission('platform.manage'));

-- No client write capability, as for refunds above. An INSERT policy scoped on
-- payout.request could not check any column of the row, so an org owner could
--   POST /rest/v1/payouts  {"kind": "automatic", "approval": "approved", ...}
-- and create an already-approved payout, to any bank account, past every guard
-- in queue_payout. payout.request is enforced by the API route instead; every
-- write goes through the service-role functions in 006_payment_functions.sql.
-- supabase/tests/settle_payout.sql checks this.
REVOKE UPDATE, INSERT, DELETE ON payouts FROM anon, authenticated;

-- =============================================
-- PLAYER BANK ACCOUNTS (#523)
-- The player's own prize destination. Readable by its owner and platform
-- admins only: unlike player_profiles there is no org-member read, because an
-- organizer has no business knowing where a player's money lands. As for the
-- organization table, no client writes: set_player_bank_account supersedes
-- rather than updates, and a blanket UPDATE policy would let a player mark
-- their own row verified.
-- =============================================
CREATE POLICY "Players can view own bank accounts"
ON player_bank_accounts FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Platform admins can view player bank accounts"
ON player_bank_accounts FOR SELECT
USING (has_global_permission('platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON player_bank_accounts FROM anon, authenticated;

-- =============================================
-- SENSITIVE DATA CONSENTS (#451)
-- A player can read their own consent history (and has_sensitive_data_consent,
-- run as the uploading user by the oku-documents storage policy, depends on
-- that). Platform admins can read everyone's, to answer a PDPA access request
-- or a complaint. No one writes from a client: record_sensitive_data_consent
-- is the only write path, and a client-inserted grant would be consent the
-- user never gave.
-- =============================================
CREATE POLICY "Users can view own sensitive data consents"
ON sensitive_data_consents FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Platform admins can view sensitive data consents"
ON sensitive_data_consents FOR SELECT
USING (has_global_permission('platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON sensitive_data_consents FROM anon, authenticated;

-- =============================================
-- PRIZE FUNDINGS / PRIZE AWARDS (#523)
-- The organizing org's payout viewers can read its prize pool; a winner can
-- read their own awards. No client writes on either, for the reason given on
-- payouts: an INSERT policy can't check the row's columns, so it would let an
-- org owner create an approved award, or a "paid" contribution, past every
-- guard in 006_payment_functions.sql. Every write goes through those
-- functions via the service role.
-- =============================================
CREATE POLICY "Org payout viewers can view prize fundings"
ON prize_fundings FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = prize_fundings.tournament_id
      AND has_org_permission(t.organization_id, 'payout.view')
  )
);

CREATE POLICY "Platform admins can view prize fundings"
ON prize_fundings FOR SELECT
USING (has_global_permission('platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON prize_fundings FROM anon, authenticated;

-- A sponsor's address is seen by the organizer who entered it and by platform
-- admins, never by the public. Written only by set_prize_funder_contacts.
CREATE POLICY "Org members can view prize funder contacts"
ON prize_funder_contacts FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = prize_funder_contacts.tournament_id
      AND has_org_permission(t.organization_id, 'tournament.view')
  )
);

CREATE POLICY "Platform admins can view prize funder contacts"
ON prize_funder_contacts FOR SELECT
USING (has_global_permission('platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON prize_funder_contacts FROM anon, authenticated;

CREATE POLICY "Org payout viewers can view prize awards"
ON prize_awards FOR SELECT
USING (has_org_permission(organization_id, 'payout.view'));

CREATE POLICY "Winners can view own prize awards"
ON prize_awards FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Platform admins can view prize awards"
ON prize_awards FOR SELECT
USING (has_global_permission('platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON prize_awards FROM anon, authenticated;

-- Prize pool returns to funders (#610): read like the prize pool itself.
CREATE POLICY "Org payout viewers can view prize returns"
ON prize_returns FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = prize_returns.tournament_id
      AND has_org_permission(t.organization_id, 'payout.view')
  )
);

CREATE POLICY "Platform admins can view prize returns"
ON prize_returns FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- CHARGEBACKS (#916)
-- RLS on and no policy: no client reads them. The admin page and the
-- functions in 006 use the service role.
-- =============================================
-- =============================================
-- TOURNAMENT CANCELLATION REQUESTS
-- Org members with tournament.delete (owner) file them through the API;
-- platform admins review them. The organization reads its own.
-- =============================================
CREATE POLICY "Org members can view own cancellation requests"
ON tournament_cancellation_requests FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = tournament_cancellation_requests.tournament_id
      AND has_org_permission(t.organization_id, 'tournament.view')
  )
);

CREATE POLICY "Platform admins can view cancellation requests"
ON tournament_cancellation_requests FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- TOURNAMENT RESCHEDULES (#592)
-- As for cancellation requests: the organization reads its own requests,
-- platform admins everything, and a player the choices on their own
-- registrations (or a dependent's).
-- =============================================
CREATE POLICY "Org members can view own reschedule requests"
ON tournament_reschedule_requests FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = tournament_reschedule_requests.tournament_id
      AND has_org_permission(t.organization_id, 'tournament.view')
  )
);

CREATE POLICY "Platform admins can view reschedule requests"
ON tournament_reschedule_requests FOR SELECT
USING (has_global_permission('platform.manage'));

CREATE POLICY "Players can view reschedule choices of own registrations"
ON tournament_reschedule_choices FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.id = tournament_reschedule_choices.registration_id
      AND can_act_for(r.player_id)
  )
);

CREATE POLICY "Platform admins can view reschedule choices"
ON tournament_reschedule_choices FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- TOURNAMENT SCHEDULE ITEMS (#524)
-- Readable wherever its tournament is: the subquery runs under the tournaments
-- policies, so a published tournament's schedule is public and a draft's is
-- visible to its organization and platform admins only.
-- =============================================
CREATE POLICY "Schedule items are visible with their tournament"
ON tournament_schedule_items FOR SELECT
USING (
  EXISTS (SELECT 1 FROM tournaments t WHERE t.id = tournament_schedule_items.tournament_id)
);

-- =============================================
-- TOURNAMENT WINNERS (#831)
-- =============================================
CREATE POLICY "Org members can view their tournaments' winners"
ON tournament_winners FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = tournament_winners.tournament_id
      AND has_org_permission(t.organization_id, 'tournament.view')
  )
);

CREATE POLICY "Winners can view their own results"
ON tournament_winners FOR SELECT
USING (can_act_for(player_id));

CREATE POLICY "Platform admins can view tournament winners"
ON tournament_winners FOR SELECT
USING (has_global_permission('platform.manage'));

-- Winner reminders (#832): service role only.
REVOKE ALL ON winner_reminders FROM anon, authenticated;

-- =============================================
-- COMMISSION SCHEDULE (#856)
-- =============================================
CREATE POLICY "Platform admins can view the commission schedule"
ON commission_rates FOR SELECT
USING (has_global_permission('platform.manage'));

-- =============================================
-- BUG REPORTS
-- Who sent a report is private: only platform admins see these rows, and
-- only the server writes them (service role). Reporters are not given read
-- access to their own rows; the success screen shows them a reference.
-- =============================================
CREATE POLICY "Platform admins can view bug reports"
ON bug_reports FOR SELECT
USING (has_global_permission('platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON bug_reports FROM anon, authenticated;

-- =============================================
-- AUDIT LOGS
-- Read-only. Only triggers write to this table.
-- Tiered visibility: platform admins > org admins > individual users.
-- =============================================
CREATE POLICY "Platform admins can view all audit logs"
ON audit_logs FOR SELECT
USING (has_global_permission('platform.manage'));

CREATE POLICY "Org admins can view org-scoped audit logs"
ON audit_logs FOR SELECT
USING (
  organization_id IS NOT NULL
  AND has_org_permission(organization_id, 'org.manage')
);

-- SELF-ONLY BY DESIGN: a users row is keyed by the account id, a
-- player_profiles row by the player id. Deliberately not can_act_for(): change
-- history on a record is not automatically visible to someone acting on its
-- behalf.
CREATE POLICY "Users can view own account audit logs"
ON audit_logs FOR SELECT
USING (
  (table_name = 'users' AND record_id = app_user_id()::text)
  OR (table_name = 'player_profiles' AND record_id = app_player_id()::text)
);

-- =============================================
-- GUARDIANSHIPS (#705)
-- The guardian, and the player if they have a login, can read the row. The
-- policy compares app_user_id() / app_player_id() directly, not can_act_for(): can_act_for() is
-- defined in terms of this table, and a guardian must not gain sight of other
-- guardians' rows through it. Clients can't write; every write goes through
-- the functions in 003.
-- =============================================
CREATE POLICY "Guardian and dependent can view their guardianship"
ON guardianships FOR SELECT
USING (
  guardian_user_id = app_user_id()
  OR dependent_player_id = app_player_id()
);

REVOKE ALL ON guardianships FROM anon;

-- Service role only: no policies, no client grants.
REVOKE ALL ON guardianship_age_out_notices FROM anon, authenticated;

-- The player can read their own helper invitations. The helper reads one
-- through the API by its token.
CREATE POLICY "Players can view their own helper invitations"
ON helper_invitations FOR SELECT
USING (player_user_id = app_user_id());

REVOKE ALL ON helper_invitations FROM anon;

-- Account claims are server-only: nothing reads them with a user client, and a
-- row carries the hash a signup presents to claim the record.
REVOKE ALL ON account_claims FROM anon, authenticated;

-- =============================================
-- TOURNAMENT PAYOUT SUMMARY VIEW
-- Views don't support RLS directly. security_invoker makes the view
-- run with the caller's identity, so the RLS policies on the underlying
-- payments and tournaments tables apply automatically.
-- Access is therefore governed by the existing "payment.view" permission:
--   - Org members with payment.view see only their own tournaments.
--   - Platform admins see all rows (via their unrestricted payments policy).
-- =============================================
ALTER VIEW tournament_payout_summary SET (security_invoker = true);

GRANT SELECT ON tournament_payout_summary TO authenticated;

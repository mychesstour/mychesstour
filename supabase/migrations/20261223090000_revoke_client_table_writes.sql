-- =============================================================================
-- Clients can't write to any public table (#951, from the #861 review).
--
-- 004_rls.sql revoked client writes table by table, and some tables were never
-- covered, so anon and authenticated kept Supabase's default INSERT, UPDATE,
-- DELETE and TRUNCATE grants on them. Every write already goes through the
-- service-role client (API routes and SECURITY DEFINER functions), and
-- browser code only touches Storage, so nothing in the app uses these grants.
--
--   Grants   REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER
--            on every table and view in public from anon and authenticated,
--            and the same in the default privileges, so a table created by a
--            later migration starts without them. SELECT grants stay as they
--            are; RLS still decides which rows a client reads.
--   Policies The client INSERT / UPDATE / ALL policies left over from before
--            every write moved behind the API are dropped:
--              organization_memberships  "Users can create own membership",
--                                        "Org inviters can manage memberships"
--                                        (members already read memberships
--                                        through "Members can view org
--                                        memberships")
--              organizations             "Authenticated users can apply as
--                                        organizer", "Org managers can update
--                                        org"
--              player_profiles           "Players can insert own profile",
--                                        "Players can update own profile"
--              tournaments               "Org members can create tournaments",
--                                        "Org members can update tournaments"
--              tournament_cancellation_requests
--                                        "Org members can file cancellation
--                                        requests"
--   Admins   Platform-admin RLS is SELECT only (#861 rule): admin writes go
--            through routes and functions, which check permissions and set the
--            audit context. Each "Platform admins full access to …" FOR ALL
--            policy becomes "Platform admins can view …" FOR SELECT, and
--            "Platform admins manage global roles" becomes "Platform admins can
--            view global roles". On roles, permissions and role_permissions
--            the "Platform admins manage …" policies are dropped: "Anyone can
--            read …" already covers an admin.
--
-- supabase/tests/table_privileges.sql fails if a client role holds a write
-- privilege on any public table or view, or if a client write policy appears.
-- =============================================================================

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLES FROM anon, authenticated;

DROP POLICY "Users can create own membership" ON organization_memberships;
DROP POLICY "Org inviters can manage memberships" ON organization_memberships;
DROP POLICY "Authenticated users can apply as organizer" ON organizations;
DROP POLICY "Org managers can update org" ON organizations;
DROP POLICY "Players can insert own profile" ON player_profiles;
DROP POLICY "Players can update own profile" ON player_profiles;
DROP POLICY "Org members can create tournaments" ON tournaments;
DROP POLICY "Org members can update tournaments" ON tournaments;
DROP POLICY "Org members can file cancellation requests" ON tournament_cancellation_requests;

DROP POLICY "Platform admins manage roles" ON roles;
DROP POLICY "Platform admins manage permissions" ON permissions;
DROP POLICY "Platform admins manage role_permissions" ON role_permissions;

DROP POLICY "Platform admins full access to bug reports" ON bug_reports;
CREATE POLICY "Platform admins can view bug reports"
ON bug_reports FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to checkout attempts" ON checkout_attempts;
CREATE POLICY "Platform admins can view checkout attempts"
ON checkout_attempts FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to bank accounts" ON organization_bank_accounts;
CREATE POLICY "Platform admins can view bank accounts"
ON organization_bank_accounts FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to org documents" ON organization_documents;
CREATE POLICY "Platform admins can view org documents"
ON organization_documents FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to memberships" ON organization_memberships;
CREATE POLICY "Platform admins can view memberships"
ON organization_memberships FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to organizations" ON organizations;
CREATE POLICY "Platform admins can view organizations"
ON organizations FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to payments" ON payments;
CREATE POLICY "Platform admins can view payments"
ON payments FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to payouts" ON payouts;
CREATE POLICY "Platform admins can view payouts"
ON payouts FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to player bank accounts" ON player_bank_accounts;
CREATE POLICY "Platform admins can view player bank accounts"
ON player_bank_accounts FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to player profiles" ON player_profiles;
CREATE POLICY "Platform admins can view player profiles"
ON player_profiles FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to prize awards" ON prize_awards;
CREATE POLICY "Platform admins can view prize awards"
ON prize_awards FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to prize funder contacts" ON prize_funder_contacts;
CREATE POLICY "Platform admins can view prize funder contacts"
ON prize_funder_contacts FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to prize fundings" ON prize_fundings;
CREATE POLICY "Platform admins can view prize fundings"
ON prize_fundings FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to prize returns" ON prize_returns;
CREATE POLICY "Platform admins can view prize returns"
ON prize_returns FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to refunds" ON refunds;
CREATE POLICY "Platform admins can view refunds"
ON refunds FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to registrations" ON registrations;
CREATE POLICY "Platform admins can view registrations"
ON registrations FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to cancellation requests" ON tournament_cancellation_requests;
CREATE POLICY "Platform admins can view cancellation requests"
ON tournament_cancellation_requests FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to reschedule choices" ON tournament_reschedule_choices;
CREATE POLICY "Platform admins can view reschedule choices"
ON tournament_reschedule_choices FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to reschedule requests" ON tournament_reschedule_requests;
CREATE POLICY "Platform admins can view reschedule requests"
ON tournament_reschedule_requests FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to tournament winners" ON tournament_winners;
CREATE POLICY "Platform admins can view tournament winners"
ON tournament_winners FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins full access to tournaments" ON tournaments;
CREATE POLICY "Platform admins can view tournaments"
ON tournaments FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

DROP POLICY "Platform admins manage global roles" ON user_global_roles;
CREATE POLICY "Platform admins can view global roles"
ON user_global_roles FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));


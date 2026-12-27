-- =============================================================================
-- Reads through the session client (#966)
--
-- User-scoped reads move from the service-role client to the caller's own
-- session, so RLS decides what they return (ADR 0039). This adds what those
-- reads need and no policy gave them:
--
--   1. invitees see the pending invitations sent to their mailbox
--   2. participants still see a tournament, and its fees, once it's cancelled
--   3. organization staff see their agreement acceptances and application, and
--      the answers to a reschedule
--   4. narrow functions for the few values a public page or any member may see
--      from a table they can't read
--
-- pending_organization_invitations_for_user stays until the app version that
-- calls it is gone: the old version keeps serving while this runs.
-- =============================================================================

-- 1. Invitations -------------------------------------------------------------

-- token_hash, and who revoked an invitation, are not for clients.
REVOKE SELECT ON organization_invitations FROM anon, authenticated;
GRANT SELECT (id, organization_id, email, role_id, status, invited_by, sent_at, expires_at)
  ON organization_invitations TO authenticated;

-- The subquery runs under the users policies, so a deactivated account (which
-- can't read its own row) sees none. The organization's own list isn't given a
-- policy: an inviter who was also invited elsewhere would get both lists mixed.
CREATE POLICY "Invitees can view their pending invitations"
ON organization_invitations FOR SELECT
TO authenticated
USING (
  status = 'pending'
  AND expires_at > now()
  AND canonical_email(email) = (
    SELECT u.email_canonical FROM users u
    WHERE u.id = (SELECT auth.uid()) AND u.deleted_at IS NULL
  )
);

-- 2. Cancelled tournaments ---------------------------------------------------

-- Whether the caller, or someone they act for, has a registration in the
-- tournament, whatever its status. SECURITY DEFINER because the registrations
-- policies read tournaments, and a tournaments policy reading registrations
-- back would recurse.
CREATE FUNCTION participates_in_tournament(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id
      AND (r.player_id = app_player_id()
           OR r.player_id IN (SELECT g.dependent_player_id FROM guardianships g
                              WHERE g.guardian_user_id = (SELECT auth.uid())
                                AND g.status = 'active'))
  );
$$;

REVOKE EXECUTE ON FUNCTION participates_in_tournament(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION participates_in_tournament(uuid) TO authenticated, service_role;

CREATE POLICY "Participants can view their cancelled tournaments"
ON tournaments FOR SELECT
TO authenticated
USING (status = 'cancelled' AND participates_in_tournament(id));

CREATE POLICY "Participants can view their cancelled tournaments"
ON tournament_entry_fees FOR SELECT
TO authenticated
USING (EXISTS (
  SELECT 1 FROM tournaments t
  WHERE t.id = tournament_entry_fees.tournament_id
    AND t.status = 'cancelled'
    AND participates_in_tournament(t.id)
));

-- 3. Organization staff ------------------------------------------------------

CREATE POLICY "Staff can view own agreement acceptances"
ON organizer_agreement_acceptances FOR SELECT
USING (is_org_member(organization_id));

-- The settings page shows what was verified, to whoever may edit it.
CREATE POLICY "Org managers can view own applications"
ON organization_applications FOR SELECT
USING (has_org_permission(organization_id, 'org.update'));

CREATE POLICY "Org members can view reschedule choices"
ON tournament_reschedule_responses FOR SELECT
USING (EXISTS (
  SELECT 1 FROM registrations r
  JOIN tournaments t ON t.id = r.tournament_id
  WHERE r.id = tournament_reschedule_responses.registration_id
    AND has_org_permission(t.organization_id, 'registration.read')
));

-- 4. Narrow functions --------------------------------------------------------

-- Any member is told whether payouts can land; where they land needs
-- bank_account.read. No row when there is no active account, or the caller
-- isn't a member.
CREATE FUNCTION organization_bank_account_status(p_org_id uuid)
RETURNS TABLE (status bank_account_status, rejection_reason text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT b.status, b.rejection_reason
  FROM organization_bank_accounts b
  WHERE b.organization_id = p_org_id
    AND b.is_active
    AND is_org_member(p_org_id);
$$;

REVOKE EXECUTE ON FUNCTION organization_bank_account_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION organization_bank_account_status(uuid) TO authenticated, service_role;

-- What a public profile shows from private tables: an age, never the date of
-- birth, and how many tournaments the player has joined. No row for a player
-- whose account is deleted.
CREATE FUNCTION public_player_facts(p_player_id uuid)
RETURNS TABLE (age integer, tournaments_joined integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT extract(year FROM age((now() AT TIME ZONE 'UTC')::date, d.date_of_birth))::integer,
         (SELECT count(*)::integer FROM active_registrations r WHERE r.player_id = p.id)
  FROM players p
  LEFT JOIN player_details d ON d.player_id = p.id
  WHERE p.id = p_player_id
    AND NOT player_account_is_deleted(p.id);
$$;

REVOKE EXECUTE ON FUNCTION public_player_facts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_player_facts(uuid) TO anon, authenticated, service_role;

-- The players of a published tournament's starting rank: confirmed, not
-- charged back, account not deleted. Empty until the page would show it:
-- registration has closed, the tournament is full, or the caller is playing.
CREATE FUNCTION tournament_starting_list(p_tournament_id uuid)
RETURNS SETOF players
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.*
  FROM tournaments t
  JOIN registrations r ON r.tournament_id = t.id AND r.status = 'confirmed'
  JOIN players p ON p.id = r.player_id
  WHERE t.id = p_tournament_id
    AND t.status = 'published'
    AND (
      now() >= COALESCE(t.registration_closed_at, t.registration_deadline)
      OR (SELECT c.count FROM get_participant_counts(ARRAY[p_tournament_id]) c) >= t.max_participants
      OR EXISTS (SELECT 1 FROM registrations own
                 WHERE own.tournament_id = t.id
                   AND own.player_id = app_player_id()
                   AND own.status = 'confirmed')
    )
    AND NOT player_account_is_deleted(p.id)
    AND NOT EXISTS (SELECT 1 FROM charged_back_registrations(ARRAY[p_tournament_id]) c
                    WHERE c.registration_id = r.id);
$$;

REVOKE EXECUTE ON FUNCTION tournament_starting_list(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tournament_starting_list(uuid) TO anon, authenticated, service_role;

-- The archive holds only published tournaments, which anyone may read, and the
-- function runs with the caller's own rights.
GRANT EXECUTE ON FUNCTION search_archived_tournaments(text, text, text, integer, integer, integer) TO anon, authenticated;

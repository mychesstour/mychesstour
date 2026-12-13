-- =============================================================================
-- Harden function privileges (#952, from the #861 review).
--
-- 1-5. Permission helpers check the caller only.
--   has_global_permission, has_org_permission and is_org_member have to be
--   executable by the client roles, because RLS policies call them. They took
--   a user id, but every policy and every session-client check passed the
--   caller's own (app_user_id() / the signed-in user). They now take no user
--   id and always check app_user_id():
--     has_global_permission(p_permission)
--     has_org_permission(p_org_id, p_permission)
--     is_org_member(p_org_id)
--   Server functions that check a user they were given (p_user_id,
--   p_admin_id, p_invited_by) call internal variants instead, which only
--   service_role can execute:
--     has_global_permission_for_user(p_user_id, p_permission)
--     has_org_permission_for_user(p_user_id, p_org_id, p_permission)
--   Those are accept/decline/nominate_payout_beneficiary,
--   request_early_payout, create/revoke_organization_invitation and
--   schedule/cancel_commission_change; their bodies are otherwise unchanged.
--   Every policy that called f(app_user_id(), ...) now calls f(...), with the
--   same meaning. The user-id signatures are dropped, and so is
--   is_org_approved, whose only caller was the tournament INSERT policy #951
--   dropped.
--
-- 6. Every function pins search_path. The 19 SECURITY INVOKER functions that
--   didn't (trigger helpers, redaction, prize maths, canonical_email, ...) get
--   SET search_path = public, like every other function here.
--
-- 7. SECURITY DEFINER trigger functions aren't executable by the client
--   roles. Postgres never runs a trigger function outside a trigger, so this
--   changes no behaviour; it makes the grants match the allowlist in
--   supabase/tests/function_privileges.sql.
--
-- 8. pg_graphql is dropped: the app uses PostgREST only.
--
-- supabase/tests/function_privileges.sql now also fails on a public function
-- without a pinned search_path, and on a client-callable function that takes
-- a user id.
--
-- Manual step, not a migration: turn on leaked password protection in
-- Supabase Auth on staging and production (a dashboard setting; Pro plan).
-- =============================================================================

-- ---- 1. Internal variants: check any user, server-only ---------------------

CREATE FUNCTION has_global_permission_for_user(p_user_id uuid, p_permission varchar(50))
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_global_roles ugr
    JOIN role_permissions rp ON rp.role_id = ugr.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE ugr.user_id = p_user_id
      AND p.key = p_permission
  );
$$;

CREATE FUNCTION has_org_permission_for_user(p_user_id uuid, p_org_id uuid, p_permission text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM organization_memberships om
    JOIN role_permissions rp ON rp.role_id = om.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE om.user_id = p_user_id
      AND om.organization_id = p_org_id
      AND p.key = p_permission
  );
$$;

REVOKE EXECUTE ON FUNCTION has_global_permission_for_user(uuid, varchar) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION has_org_permission_for_user(uuid, uuid, text)  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION has_global_permission_for_user(uuid, varchar) TO service_role;
GRANT EXECUTE ON FUNCTION has_org_permission_for_user(uuid, uuid, text)  TO service_role;

-- ---- 2. Caller-only helpers, for RLS policies and session checks -----------

CREATE FUNCTION has_global_permission(p_permission varchar(50))
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT has_global_permission_for_user(app_user_id(), p_permission);
$$;

CREATE FUNCTION has_org_permission(p_org_id uuid, p_permission text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT has_org_permission_for_user(app_user_id(), p_org_id, p_permission);
$$;

CREATE FUNCTION is_org_member(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM organization_memberships
    WHERE user_id = app_user_id() AND organization_id = p_org_id
  );
$$;

REVOKE EXECUTE ON FUNCTION has_global_permission(varchar) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION has_org_permission(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION is_org_member(uuid)            FROM PUBLIC;
GRANT EXECUTE ON FUNCTION has_global_permission(varchar) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION has_org_permission(uuid, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION is_org_member(uuid)            TO anon, authenticated, service_role;

-- ---- 3. Policies call the caller-only helpers ------------------------------

ALTER POLICY "Org admins can view org-scoped audit logs" ON audit_logs
  USING (((organization_id IS NOT NULL) AND has_org_permission(organization_id, 'org.manage')));

ALTER POLICY "Platform admins can view all audit logs" ON audit_logs
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Platform admins can view bug reports" ON bug_reports
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org members can view tournament checkout attempts" ON checkout_attempts
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = checkout_attempts.tournament_id) AND has_org_permission(t.organization_id, 'payment.view')))));

ALTER POLICY "Platform admins can view checkout attempts" ON checkout_attempts
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Platform admins can view the commission schedule" ON commission_rates
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org bank managers can view own bank accounts" ON organization_bank_accounts
  USING (has_org_permission(organization_id, 'bank_account.manage'));

ALTER POLICY "Platform admins can view bank accounts" ON organization_bank_accounts
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org managers can view own documents" ON organization_documents
  USING (has_org_permission(organization_id, 'org.manage'));

ALTER POLICY "Platform admins can view org documents" ON organization_documents
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Members can view org memberships" ON organization_memberships
  USING (is_org_member(organization_id));

ALTER POLICY "Platform admins can view memberships" ON organization_memberships
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Members can view own org" ON organizations
  USING (is_org_member(id));

ALTER POLICY "Platform admins can view organizations" ON organizations
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org members can view tournament payments" ON payments
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = payments.tournament_id) AND has_org_permission(t.organization_id, 'payment.view')))));

ALTER POLICY "Platform admins can view payments" ON payments
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org payout viewers can view payouts" ON payouts
  USING ((has_org_permission(organization_id, 'payout.view') OR has_org_permission(recipient_organization_id, 'payout.view')));

ALTER POLICY "Platform admins can view payouts" ON payouts
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Platform admins can view player bank accounts" ON player_bank_accounts
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Platform admins can view player profiles" ON player_profiles
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org payout viewers can view prize awards" ON prize_awards
  USING (has_org_permission(organization_id, 'payout.view'));

ALTER POLICY "Platform admins can view prize awards" ON prize_awards
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org members can view prize funder contacts" ON prize_funder_contacts
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = prize_funder_contacts.tournament_id) AND has_org_permission(t.organization_id, 'tournament.view')))));

ALTER POLICY "Platform admins can view prize funder contacts" ON prize_funder_contacts
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org payout viewers can view prize fundings" ON prize_fundings
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = prize_fundings.tournament_id) AND has_org_permission(t.organization_id, 'payout.view')))));

ALTER POLICY "Platform admins can view prize fundings" ON prize_fundings
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org payout viewers can view prize returns" ON prize_returns
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = prize_returns.tournament_id) AND has_org_permission(t.organization_id, 'payout.view')))));

ALTER POLICY "Platform admins can view prize returns" ON prize_returns
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org refund managers can view tournament refunds" ON refunds
  USING ((EXISTS ( SELECT 1
   FROM (registrations r
     JOIN tournaments t ON ((t.id = r.tournament_id)))
  WHERE ((r.id = refunds.registration_id) AND has_org_permission(t.organization_id, 'refund.manage')))));

ALTER POLICY "Platform admins can view refunds" ON refunds
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org members can view tournament registrations" ON registrations
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = registrations.tournament_id) AND has_org_permission(t.organization_id, 'registration.view')))));

ALTER POLICY "Platform admins can view registrations" ON registrations
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Platform admins can view sensitive data consents" ON sensitive_data_consents
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org members can view own cancellation requests" ON tournament_cancellation_requests
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = tournament_cancellation_requests.tournament_id) AND has_org_permission(t.organization_id, 'tournament.view')))));

ALTER POLICY "Platform admins can view cancellation requests" ON tournament_cancellation_requests
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Platform admins can view reschedule choices" ON tournament_reschedule_choices
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org members can view own reschedule requests" ON tournament_reschedule_requests
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = tournament_reschedule_requests.tournament_id) AND has_org_permission(t.organization_id, 'tournament.view')))));

ALTER POLICY "Platform admins can view reschedule requests" ON tournament_reschedule_requests
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org members can view their tournaments' winners" ON tournament_winners
  USING ((EXISTS ( SELECT 1
   FROM tournaments t
  WHERE ((t.id = tournament_winners.tournament_id) AND has_org_permission(t.organization_id, 'tournament.view')))));

ALTER POLICY "Platform admins can view tournament winners" ON tournament_winners
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Org members can view own tournaments" ON tournaments
  USING (has_org_permission(organization_id, 'tournament.view'));

ALTER POLICY "Platform admins can view tournaments" ON tournaments
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Platform admins can view global roles" ON user_global_roles
  USING (has_global_permission('platform.manage'));

ALTER POLICY "Platform admins can view all users" ON users
  USING (has_global_permission('platform.manage'));

ALTER POLICY "OKU documents readable by those acting for the player or admin" ON storage.objects
  USING (((bucket_id = 'oku-documents') AND (
CASE
    WHEN ((storage.foldername(name))[2] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN can_act_for(((storage.foldername(name))[2])::uuid)
    ELSE false
END OR has_global_permission('platform.manage'))));

ALTER POLICY "Org documents readable by uploader or admin" ON storage.objects
  USING (((bucket_id = 'organization-documents') AND (((storage.foldername(name))[2] = (app_user_id())::text) OR has_global_permission('platform.manage'))));

ALTER POLICY "Org managers can delete org avatar" ON storage.objects
  USING (((bucket_id = 'avatars') AND ((storage.foldername(name))[1] = 'organizations') AND has_org_permission(((storage.foldername(name))[2])::uuid, 'org.manage')));

ALTER POLICY "Org managers can manage org avatar" ON storage.objects
  WITH CHECK (((bucket_id = 'avatars') AND ((storage.foldername(name))[1] = 'organizations') AND has_org_permission(((storage.foldername(name))[2])::uuid, 'org.manage')));

-- ---- 4. Server functions check the user they were given --------------------

CREATE OR REPLACE FUNCTION public.accept_payout_nomination(p_tournament_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_tournament tournaments;

  v_problem    text;

  v_accepted   timestamptz := now();

BEGIN

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';

  END IF;

  IF v_tournament.beneficiary_organization_id IS NULL THEN

    RAISE EXCEPTION 'NOMINATION_NOT_FOUND: this tournament has no pending nomination' USING ERRCODE = 'P0002';

  END IF;

  IF NOT has_org_permission_for_user(p_user_id, v_tournament.beneficiary_organization_id, 'payout.request') THEN

    RAISE EXCEPTION 'NOMINATION_FORBIDDEN: payout.request is required on the nominated organization'

      USING ERRCODE = '42501';

  END IF;

  -- Idempotent: a double-click or a retried request is not an error.

  IF v_tournament.beneficiary_accepted_at IS NOT NULL THEN

    RETURN jsonb_build_object(

      'tournament_id',               p_tournament_id,

      'beneficiary_organization_id', v_tournament.beneficiary_organization_id,

      'beneficiary_accepted_at',     v_tournament.beneficiary_accepted_at,

      'already_accepted',            true

    );

  END IF;

  IF v_tournament.status = 'cancelled' THEN

    RAISE EXCEPTION 'NOMINATION_CLOSED: this tournament is cancelled' USING ERRCODE = 'P0001';

  END IF;

  -- Re-checked: the nominee may have lapsed since it was nominated.

  v_problem := payout_recipient_problem(v_tournament.beneficiary_organization_id);

  IF v_problem IS NOT NULL THEN

    RAISE EXCEPTION 'NOMINEE_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';

  END IF;

  UPDATE tournaments SET beneficiary_accepted_at = v_accepted WHERE id = p_tournament_id;

  RETURN jsonb_build_object(

    'tournament_id',               p_tournament_id,

    'beneficiary_organization_id', v_tournament.beneficiary_organization_id,

    'beneficiary_accepted_at',     v_accepted,

    'already_accepted',            false

  );

END;

$function$
;

CREATE OR REPLACE FUNCTION public.cancel_commission_change(p_change_id uuid, p_admin_id uuid)
 RETURNS commission_rates
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_row commission_rates;

BEGIN

  IF p_admin_id IS NULL OR NOT has_global_permission_for_user(p_admin_id, 'platform.manage') THEN

    RAISE EXCEPTION 'COMMISSION_FORBIDDEN: only a platform admin can change the commission'

      USING ERRCODE = '42501';

  END IF;

  SELECT * INTO v_row FROM commission_rates WHERE id = p_change_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'commission change % not found', p_change_id USING ERRCODE = 'P0002';

  END IF;

  IF v_row.cancelled_at IS NOT NULL THEN

    RAISE EXCEPTION 'COMMISSION_CHANGE_ALREADY_CANCELLED: the change to % was cancelled at %',

      v_row.rate, v_row.cancelled_at

      USING ERRCODE = 'P0001';

  END IF;

  IF v_row.effective_at <= now() THEN

    RAISE EXCEPTION 'COMMISSION_CHANGE_IN_EFFECT: the change to % took effect at %; schedule a new change instead',

      v_row.rate, v_row.effective_at

      USING ERRCODE = 'P0001';

  END IF;

  UPDATE commission_rates

  SET cancelled_at = now(),

      cancelled_by = p_admin_id

  WHERE id = p_change_id

  RETURNING * INTO v_row;

  RETURN v_row;

END;

$function$
;

CREATE OR REPLACE FUNCTION public.create_organization_invitation(p_org_id uuid, p_email text, p_role text, p_invited_by uuid, p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_email   text := lower(btrim(p_email));

  v_role_id integer;

  v_id      uuid;

  v_created timestamptz;

  v_expires timestamptz;

  v_resent  boolean;

BEGIN

  IF NOT has_org_permission_for_user(p_invited_by, p_org_id, 'org.invite') THEN

    RAISE EXCEPTION 'INVITATION_FORBIDDEN: org.invite is required' USING ERRCODE = '42501';

  END IF;

  IF NOT EXISTS (

    SELECT 1 FROM organizations

     WHERE id = p_org_id AND approval_status = 'approved' AND deleted_at IS NULL

  ) THEN

    RAISE EXCEPTION 'INVITATION_ORG_UNAVAILABLE: organization % is not approved', p_org_id

      USING ERRCODE = 'P0001';

  END IF;

  -- Owner is never offered by invitation.

  SELECT id INTO v_role_id FROM roles

   WHERE name = p_role AND scope = 'organization' AND name IN ('admin', 'member');

  IF v_role_id IS NULL THEN

    RAISE EXCEPTION 'INVITATION_INVALID_ROLE: % cannot be offered by invitation', p_role

      USING ERRCODE = '22023';

  END IF;

  IF EXISTS (

    SELECT 1 FROM organization_memberships m

      JOIN users u ON u.id = m.user_id

     WHERE m.organization_id = p_org_id

       AND u.email = v_email

       AND u.deleted_at IS NULL

  ) THEN

    RAISE EXCEPTION 'INVITATION_ALREADY_MEMBER: % is already a member', v_email

      USING ERRCODE = '23505';

  END IF;

  INSERT INTO organization_invitations AS i

    (organization_id, email, role_id, token_hash, invited_by, expires_at)

  VALUES

    (p_org_id, v_email, v_role_id, p_token_hash, p_invited_by, now() + interval '30 days')

  ON CONFLICT (organization_id, email) WHERE status = 'pending'

  DO UPDATE SET

    role_id    = EXCLUDED.role_id,

    token_hash = EXCLUDED.token_hash,

    invited_by = EXCLUDED.invited_by,

    created_at = now(),

    expires_at = EXCLUDED.expires_at

  -- xmax is non-zero on the row an ON CONFLICT update rewrote, zero on a fresh insert.

  RETURNING i.id, i.created_at, i.expires_at, (i.xmax <> 0)

    INTO v_id, v_created, v_expires, v_resent;

  RETURN jsonb_build_object(

    'id',         v_id,

    'email',      v_email,

    'role',       p_role,

    'created_at', v_created,

    'expires_at', v_expires,

    'resent',     v_resent

  );

END;

$function$
;

CREATE OR REPLACE FUNCTION public.decline_payout_nomination(p_tournament_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_tournament tournaments;

BEGIN

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';

  END IF;

  IF v_tournament.beneficiary_organization_id IS NULL THEN

    RAISE EXCEPTION 'NOMINATION_NOT_FOUND: this tournament has no pending nomination' USING ERRCODE = 'P0002';

  END IF;

  IF NOT has_org_permission_for_user(p_user_id, v_tournament.beneficiary_organization_id, 'payout.request') THEN

    RAISE EXCEPTION 'NOMINATION_FORBIDDEN: payout.request is required on the nominated organization'

      USING ERRCODE = '42501';

  END IF;

  IF v_tournament.beneficiary_accepted_at IS NOT NULL THEN

    RAISE EXCEPTION 'NOMINATION_ACCEPTED: an accepted nomination can only be withdrawn by the organizer'

      USING ERRCODE = 'P0001';

  END IF;

  UPDATE tournaments

    SET beneficiary_organization_id = NULL,

        beneficiary_accepted_at     = NULL

    WHERE id = p_tournament_id;

  RETURN jsonb_build_object(

    'tournament_id',            p_tournament_id,

    'declined_organization_id', v_tournament.beneficiary_organization_id

  );

END;

$function$
;

CREATE OR REPLACE FUNCTION public.nominate_payout_beneficiary(p_tournament_id uuid, p_beneficiary_org_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_tournament tournaments;

  v_problem    text;

BEGIN

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';

  END IF;

  IF NOT has_org_permission_for_user(p_user_id, v_tournament.organization_id, 'payout.request') THEN

    RAISE EXCEPTION 'NOMINATION_FORBIDDEN: payout.request is required on the organizing organization'

      USING ERRCODE = '42501';

  END IF;

  IF v_tournament.status = 'cancelled' THEN

    RAISE EXCEPTION 'NOMINATION_CLOSED: this tournament is cancelled' USING ERRCODE = 'P0001';

  END IF;

  IF p_beneficiary_org_id IS NOT NULL THEN

    IF p_beneficiary_org_id = v_tournament.organization_id THEN

      RAISE EXCEPTION 'NOMINATION_SELF: an organization cannot nominate itself' USING ERRCODE = 'P0001';

    END IF;

    v_problem := payout_recipient_problem(p_beneficiary_org_id);

    IF v_problem IS NOT NULL THEN

      RAISE EXCEPTION 'NOMINEE_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';

    END IF;

  END IF;

  UPDATE tournaments

    SET beneficiary_organization_id = p_beneficiary_org_id,

        beneficiary_accepted_at     = NULL

    WHERE id = p_tournament_id;

  RETURN jsonb_build_object(

    'tournament_id',               p_tournament_id,

    'beneficiary_organization_id', p_beneficiary_org_id,

    'beneficiary_accepted_at',     NULL

  );

END;

$function$
;

CREATE OR REPLACE FUNCTION public.request_early_payout(p_tournament_id uuid, p_user_id uuid, p_amount_cents integer, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  -- Mirrors MIN_PAYOUT_CENTS in src/services/payouts/constants.ts.

  c_min_payout_cents CONSTANT integer := 1000;

  v_tournament tournaments;

  v_problem    text;

  v_cap        integer;

  v_seq        smallint;

  v_bank_id    uuid;

  v_id         uuid;

BEGIN

  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN

    RAISE EXCEPTION 'EARLY_PAYOUT_INVALID: the amount must be a positive number of cents'

      USING ERRCODE = 'P0001';

  END IF;

  IF p_reason IS NULL OR btrim(p_reason) = '' THEN

    RAISE EXCEPTION 'EARLY_PAYOUT_INVALID: a reason is required' USING ERRCODE = 'P0001';

  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';

  END IF;

  IF NOT has_org_permission_for_user(p_user_id, v_tournament.organization_id, 'payout.request') THEN

    RAISE EXCEPTION 'PAYOUT_FORBIDDEN: payout.request is required on the organizing organization'

      USING ERRCODE = '42501';

  END IF;

  v_problem := early_payout_problem(p_tournament_id);

  IF v_problem IS NOT NULL THEN

    RAISE EXCEPTION 'EARLY_PAYOUT_NOT_ALLOWED: %', v_problem USING ERRCODE = 'P0001';

  END IF;

  SELECT c.cap_cents INTO v_cap FROM early_payout_cap(p_tournament_id) c;

  IF p_amount_cents > v_cap THEN

    RAISE EXCEPTION 'EARLY_PAYOUT_EXCEEDS_CAP: % cents requested, % cents can be paid early',

      p_amount_cents, v_cap

      USING ERRCODE = 'P0001';

  END IF;

  IF p_amount_cents < c_min_payout_cents THEN

    RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents requested, the minimum is %',

      p_amount_cents, c_min_payout_cents

      USING ERRCODE = 'P0001';

  END IF;

  -- early_payout_problem has already refused when both slots are held.

  SELECT s INTO v_seq

    FROM generate_series(1, 2) s

    WHERE NOT EXISTS (

      SELECT 1 FROM payouts p

      WHERE p.tournament_id = p_tournament_id

        AND p.kind = 'early'

        AND p.approval <> 'rejected'

        AND p.status <> 'failed'

        AND p.request_seq = s

    )

    ORDER BY s

    LIMIT 1;

  SELECT b.id INTO v_bank_id

    FROM organization_bank_accounts b

    WHERE b.organization_id = v_tournament.organization_id AND b.is_active AND b.status = 'verified';

  INSERT INTO payouts (

    tournament_id, organization_id, recipient_organization_id, bank_account_id,

    kind, request_seq, amount_cents, approval, reason, requested_by

  ) VALUES (

    p_tournament_id, v_tournament.organization_id, v_tournament.organization_id, v_bank_id,

    'early', v_seq, p_amount_cents, 'pending', btrim(p_reason), p_user_id

  )

  RETURNING id INTO v_id;

  -- This request is the retry of a failed one in the same slot, if there is one.

  UPDATE payouts

    SET superseded_by = v_id

    WHERE tournament_id = p_tournament_id

      AND kind = 'early'

      AND request_seq = v_seq

      AND status = 'failed'

      AND superseded_by IS NULL;

  RETURN v_id;

END;

$function$
;

CREATE OR REPLACE FUNCTION public.revoke_organization_invitation(p_invitation_id uuid, p_org_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_inv organization_invitations;

BEGIN

  SELECT * INTO v_inv FROM organization_invitations

   WHERE id = p_invitation_id AND organization_id = p_org_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'INVITATION_NOT_FOUND: invitation % not found', p_invitation_id

      USING ERRCODE = 'P0002';

  END IF;

  IF NOT has_org_permission_for_user(p_user_id, p_org_id, 'org.invite') THEN

    RAISE EXCEPTION 'INVITATION_FORBIDDEN: org.invite is required' USING ERRCODE = '42501';

  END IF;

  IF v_inv.status <> 'pending' THEN

    RAISE EXCEPTION 'INVITATION_CLOSED: this invitation was %', v_inv.status USING ERRCODE = 'P0001';

  END IF;

  UPDATE organization_invitations

     SET status = 'revoked', responded_at = now(), responded_by = p_user_id

   WHERE id = v_inv.id;

  RETURN jsonb_build_object('id', v_inv.id, 'email', v_inv.email);

END;

$function$
;

CREATE OR REPLACE FUNCTION public.schedule_commission_change(p_rate numeric, p_effective_at timestamp with time zone, p_admin_id uuid)
 RETURNS commission_rates
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_pending   commission_rates;

  v_current   numeric;

  v_effective timestamptz;

  v_row       commission_rates;

BEGIN

  IF p_admin_id IS NULL OR NOT has_global_permission_for_user(p_admin_id, 'platform.manage') THEN

    RAISE EXCEPTION 'COMMISSION_FORBIDDEN: only a platform admin can change the commission'

      USING ERRCODE = '42501';

  END IF;

  IF p_rate IS NULL OR p_rate < 0 OR p_rate > 100 OR p_rate <> round(p_rate, 2) THEN

    RAISE EXCEPTION 'INVALID_COMMISSION_RATE: the rate must be between 0 and 100 with at most 2 decimal places, got %', p_rate

      USING ERRCODE = '22023';

  END IF;

  LOCK TABLE commission_rates IN SHARE ROW EXCLUSIVE MODE;

  SELECT * INTO v_pending

  FROM commission_rates

  WHERE cancelled_at IS NULL

    AND effective_at > now()

  ORDER BY effective_at

  LIMIT 1;

  IF FOUND THEN

    RAISE EXCEPTION 'COMMISSION_CHANGE_PENDING: a change to % takes effect at %; cancel it first',

      v_pending.rate, v_pending.effective_at

      USING ERRCODE = 'P0001';

  END IF;

  v_effective := GREATEST(COALESCE(p_effective_at, now()), now());

  v_current   := commission_rate_at(now());

  IF p_rate = v_current THEN

    RAISE EXCEPTION 'COMMISSION_RATE_UNCHANGED: the commission is already %', v_current

      USING ERRCODE = 'P0001';

  END IF;

  IF p_rate > v_current AND v_effective < now() + interval '28 days' THEN

    RAISE EXCEPTION 'COMMISSION_INCREASE_TOO_SOON: an increase from % to % can take effect no earlier than %',

      v_current, p_rate, now() + interval '28 days'

      USING ERRCODE = 'P0001';

  END IF;

  INSERT INTO commission_rates (rate, effective_at, created_by)

  VALUES (p_rate, v_effective, p_admin_id)

  RETURNING * INTO v_row;

  RETURN v_row;

END;

$function$
;

-- ---- 5. Drop the user-id signatures, and is_org_approved -------------------

DROP FUNCTION has_global_permission(uuid, varchar);
DROP FUNCTION has_org_permission(uuid, uuid, text);
DROP FUNCTION is_org_member(uuid, uuid);
DROP FUNCTION is_org_approved(uuid);

-- ---- 6. Every function pins search_path ------------------------------------

ALTER FUNCTION update_updated_at_column() SET search_path = public;
ALTER FUNCTION canonical_email(text) SET search_path = public;
ALTER FUNCTION redact_jsonb_columns(jsonb, text[]) SET search_path = public;
ALTER FUNCTION redact_jsonb_filenames(jsonb, text[]) SET search_path = public;
ALTER FUNCTION redact_audit_snapshot(text, jsonb) SET search_path = public;
ALTER FUNCTION anonymise_jsonb_except(jsonb, text[]) SET search_path = public;
ALTER FUNCTION audit_log_retention() SET search_path = public;
ALTER FUNCTION check_tournament_capacity() SET search_path = public;
ALTER FUNCTION guard_consent_immutable() SET search_path = public;
ALTER FUNCTION current_organizer_agreement_version() SET search_path = public;
ALTER FUNCTION refund_fire_due(timestamptz, interval) SET search_path = public;
ALTER FUNCTION declared_prize_total_cents(jsonb) SET search_path = public;
ALTER FUNCTION declared_prize_amount_cents(jsonb, text, text) SET search_path = public;
ALTER FUNCTION declared_prize_funders(jsonb) SET search_path = public;
ALTER FUNCTION compute_registration_amounts(integer, numeric) SET search_path = public;
ALTER FUNCTION is_declared_prize(jsonb, text, text) SET search_path = public;
ALTER FUNCTION declares_prizes(jsonb) SET search_path = public;
ALTER FUNCTION entry_fees_without_validity(jsonb) SET search_path = public;
ALTER FUNCTION shift_entry_fee_validity(jsonb, integer) SET search_path = public;

-- ---- 7. Trigger functions aren't client-executable -------------------------

REVOKE EXECUTE ON FUNCTION
  audit_trigger_func(),
  fix_tournament_commission_rate(),
  guard_tournament_beneficiary_columns(),
  guard_tournament_paid_fields(),
  guard_tournament_prizes_in_checkout(),
  guard_tournament_seats_taken(),
  guard_users_identity_columns(),
  handle_new_user()
FROM PUBLIC, anon, authenticated;

-- ---- 8. No GraphQL ---------------------------------------------------------

DROP EXTENSION IF EXISTS pg_graphql;

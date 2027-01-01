-- =============================================================================
-- tournament_details: functions (#1103)
-- The nomination functions call payout_recipient_problem, which comes with
-- payouts (#1118); PL/pgSQL resolves it when they run.
-- =============================================================================

-- Defence in depth for the payout beneficiary. Clients can't write to
-- tournament_details, but if a client write ever came back, an organization
-- could redirect its payout with no acceptance, past the functions below. So
-- a statement driven by a user JWT (auth.uid() set) may not set or change
-- beneficiary_organization_id / beneficiary_accepted_at; the nomination
-- functions run through the service role, which has none.
-- For every session it also refuses a beneficiary that is the organizing
-- organization itself (the doc's "not a CHECK" rule: it reads tournaments),
-- and any change to the beneficiary pair once a player has paid (a line of a
-- 'paid' checkout attempt), so a nomination still pending then lapses. Only
-- deleting the beneficiary organization itself still clears its id (ON DELETE
-- SET NULL), or a lapsed nomination would block that deletion for good. The
-- message matches guard_tournament_paid_fields', which the routes map to a
-- 409. payments and checkout_attempts come later (#1111, #1112), resolved
-- when this runs.
CREATE FUNCTION guard_tournament_beneficiary_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.beneficiary_organization_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = NEW.tournament_id
      AND t.organization_id = NEW.beneficiary_organization_id
  ) THEN
    RAISE EXCEPTION 'NOMINATION_SELF: an organization cannot be its own tournament''s beneficiary'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE'
     AND (NEW.beneficiary_organization_id, NEW.beneficiary_accepted_at)
         IS DISTINCT FROM (OLD.beneficiary_organization_id, OLD.beneficiary_accepted_at)
     AND EXISTS (
       SELECT 1
       FROM payments p
       JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
       WHERE p.tournament_id = NEW.tournament_id
         AND c.status = 'paid'
     )
     AND NOT (
       NEW.beneficiary_organization_id IS NULL
       AND NEW.beneficiary_accepted_at IS NOT DISTINCT FROM OLD.beneficiary_accepted_at
       AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = OLD.beneficiary_organization_id)
     ) THEN
    RAISE EXCEPTION
      'tournament % has paid registrations; these fields are locked: beneficiary_organization_id, beneficiary_accepted_at',
      NEW.tournament_id
      USING ERRCODE = 'P0001';
  END IF;

  IF (SELECT auth.uid()) IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.beneficiary_organization_id IS NOT NULL OR NEW.beneficiary_accepted_at IS NOT NULL THEN
      RAISE EXCEPTION 'tournament_details.beneficiary_* cannot be set by a client session'
        USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.beneficiary_organization_id IS DISTINCT FROM OLD.beneficiary_organization_id
     OR NEW.beneficiary_accepted_at IS DISTINCT FROM OLD.beneficiary_accepted_at THEN
    RAISE EXCEPTION 'tournament_details.beneficiary_* cannot be set by a client session'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_tournament_beneficiary_columns() FROM PUBLIC, anon, authenticated;

-- The organizer nominates another approved organization to receive the
-- tournament's payout, or clears the nomination (p_beneficiary_org_id NULL).
-- A nomination redirects nothing until the nominee accepts it.
CREATE FUNCTION nominate_payout_beneficiary(
  p_tournament_id      uuid,
  p_beneficiary_org_id uuid,
  p_user_id            uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_problem    text;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_tournament.organization_id, 'payout.beneficiary.nominate', 'NOMINATION_FORBIDDEN');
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

  UPDATE tournament_details
    SET beneficiary_organization_id = p_beneficiary_org_id,
        beneficiary_accepted_at     = NULL
    WHERE tournament_id = p_tournament_id;

  RETURN jsonb_build_object(
    'tournament_id',               p_tournament_id,
    'beneficiary_organization_id', p_beneficiary_org_id,
    'beneficiary_accepted_at',     NULL
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION nominate_payout_beneficiary(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION nominate_payout_beneficiary(uuid, uuid, uuid) TO service_role;

-- The nominee accepts. Idempotent: a double-click or a retry isn't an error.
-- The nominee's eligibility is checked again: it may have lapsed since.
CREATE FUNCTION accept_payout_nomination(p_tournament_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_details    tournament_details;
  v_problem    text;
  v_accepted   timestamptz := now();
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_details FROM tournament_details WHERE tournament_id = p_tournament_id FOR UPDATE;
  IF v_details.beneficiary_organization_id IS NULL THEN
    RAISE EXCEPTION 'NOMINATION_NOT_FOUND: this tournament has no pending nomination' USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_details.beneficiary_organization_id, 'payout.beneficiary.respond', 'NOMINATION_FORBIDDEN');

  IF v_details.beneficiary_accepted_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'tournament_id',               p_tournament_id,
      'beneficiary_organization_id', v_details.beneficiary_organization_id,
      'beneficiary_accepted_at',     v_details.beneficiary_accepted_at,
      'already_accepted',            true
    );
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'NOMINATION_CLOSED: this tournament is cancelled' USING ERRCODE = 'P0001';
  END IF;
  v_problem := payout_recipient_problem(v_details.beneficiary_organization_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'NOMINEE_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';
  END IF;

  UPDATE tournament_details SET beneficiary_accepted_at = v_accepted WHERE tournament_id = p_tournament_id;

  RETURN jsonb_build_object(
    'tournament_id',               p_tournament_id,
    'beneficiary_organization_id', v_details.beneficiary_organization_id,
    'beneficiary_accepted_at',     v_accepted,
    'already_accepted',            false
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION accept_payout_nomination(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION accept_payout_nomination(uuid, uuid) TO service_role;

-- The nominee declines a nomination it hasn't accepted; an accepted one can
-- only be withdrawn by the organizer (nominate_payout_beneficiary with NULL).
CREATE FUNCTION decline_payout_nomination(p_tournament_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_details tournament_details;
BEGIN
  PERFORM 1 FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_details FROM tournament_details WHERE tournament_id = p_tournament_id FOR UPDATE;
  IF v_details.beneficiary_organization_id IS NULL THEN
    RAISE EXCEPTION 'NOMINATION_NOT_FOUND: this tournament has no pending nomination' USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_details.beneficiary_organization_id, 'payout.beneficiary.respond', 'NOMINATION_FORBIDDEN');
  IF v_details.beneficiary_accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'NOMINATION_ACCEPTED: an accepted nomination can only be withdrawn by the organizer'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE tournament_details
    SET beneficiary_organization_id = NULL,
        beneficiary_accepted_at     = NULL
    WHERE tournament_id = p_tournament_id;

  RETURN jsonb_build_object(
    'tournament_id',            p_tournament_id,
    'declined_organization_id', v_details.beneficiary_organization_id
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION decline_payout_nomination(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION decline_payout_nomination(uuid, uuid) TO service_role;

-- A tournament's commission terms are fixed when it leaves draft (#856,
-- #1058): the organization's pricing plan in force then (its latest
-- organization_pricing_plans row) and that plan's rate and minimum in force
-- then (commission_rate_at). One function, two triggers:
--   on tournaments (fix_commission_rate, AFTER INSERT OR UPDATE OF status):
--     a non-draft tournament whose terms aren't fixed yet gets them;
--   on tournament_details (fix_commission_rate, BEFORE UPDATE): terms once
--     fixed can't change (COMMISSION_RATE_FIXED).
-- SECURITY DEFINER so it reads the plan and the schedule whoever publishes.
CREATE FUNCTION fix_tournament_commission_rate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan  pricing_plan;
  v_terms commission_rates;
BEGIN
  IF TG_TABLE_NAME = 'tournament_details' THEN
    IF OLD.commission_rate IS NOT NULL
       AND (NEW.commission_rate, NEW.commission_min_cents)
           IS DISTINCT FROM (OLD.commission_rate, OLD.commission_min_cents) THEN
      RAISE EXCEPTION 'COMMISSION_RATE_FIXED: tournament % was published at a commission of % (minimum % sen), which cannot change',
        NEW.tournament_id, OLD.commission_rate, OLD.commission_min_cents
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'draft'
     OR EXISTS (SELECT 1 FROM tournament_details
                WHERE tournament_id = NEW.id AND commission_rate IS NOT NULL) THEN
    RETURN NULL;
  END IF;

  SELECT plan INTO v_plan
  FROM organization_pricing_plans
  WHERE organization_id = NEW.organization_id
    AND created_at <= now()
  ORDER BY created_at DESC, id DESC
  LIMIT 1;
  IF v_plan IS NULL THEN
    RAISE EXCEPTION 'NO_PRICING_PLAN: organization % has no pricing plan, so tournament % cannot be published',
      NEW.organization_id, NEW.id
      USING ERRCODE = 'P0001';
  END IF;

  v_terms := commission_rate_at(v_plan, now());
  IF v_terms.rate IS NULL THEN
    RAISE EXCEPTION 'NO_COMMISSION_RATE: no % commission is in effect, so tournament % cannot be published',
      v_plan, NEW.id
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO tournament_details (tournament_id, commission_rate, commission_min_cents)
  VALUES (NEW.id, v_terms.rate, v_terms.min_cents)
  ON CONFLICT (tournament_id) DO UPDATE
    SET commission_rate      = EXCLUDED.commission_rate,
        commission_min_cents = EXCLUDED.commission_min_cents
    WHERE tournament_details.commission_rate IS NULL;

  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION fix_tournament_commission_rate() FROM PUBLIC, anon, authenticated;

-- Creates a new tournament's tournament_details row in the same statement, so
-- creating a draft is one insert into tournaments. Fires before
-- fix_commission_rate (AFTER triggers run in name order), whose upsert then
-- fills in the terms of a tournament inserted already published. SECURITY
-- DEFINER: clients can't write tournament_details.
CREATE FUNCTION create_tournament_details()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO tournament_details (tournament_id)
  VALUES (NEW.id)
  ON CONFLICT (tournament_id) DO NOTHING;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION create_tournament_details() FROM PUBLIC, anon, authenticated;

-- Every tournament has a tournament_details row (trg_tournaments_has_details,
-- deferred to commit). create_tournament_details makes it; this catches a
-- tournament whose row is missing anyway.
CREATE FUNCTION check_tournament_has_details()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM tournaments WHERE id = NEW.id)
     AND NOT EXISTS (SELECT 1 FROM tournament_details WHERE tournament_id = NEW.id) THEN
    RAISE EXCEPTION 'TOURNAMENT_DETAILS_REQUIRED: tournament % has no tournament_details row', NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_tournament_has_details() FROM PUBLIC, anon, authenticated;

-- At commit, for a tournament a statement touched (through tournaments.status
-- or its tournament_details row): commission terms are set exactly when the
-- tournament isn't a draft (trg_tournament_details_commission_fixed), and
-- published_by only once published_at is (trg_tournament_details_published_by).
CREATE FUNCTION check_tournament_details_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id      uuid := (to_jsonb(NEW) ->> CASE WHEN TG_TABLE_NAME = 'tournaments' THEN 'id' ELSE 'tournament_id' END)::uuid;
  v_t       tournaments;
  v_details tournament_details;
BEGIN
  SELECT * INTO v_t FROM tournaments WHERE id = v_id;
  SELECT * INTO v_details FROM tournament_details WHERE tournament_id = v_id;
  IF v_t.id IS NULL OR v_details.tournament_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF TG_ARGV[0] = 'commission'
     AND (v_details.commission_rate IS NULL) <> (v_t.status = 'draft') THEN
    RAISE EXCEPTION 'COMMISSION_NOT_FIXED: tournament % is % but its commission is %',
      v_id, v_t.status, COALESCE(v_details.commission_rate::text, 'not set')
      USING ERRCODE = '23514';
  END IF;

  IF TG_ARGV[0] = 'published_by'
     AND v_details.published_by IS NOT NULL AND v_t.published_at IS NULL THEN
    RAISE EXCEPTION 'PUBLISHED_BY_BEFORE_PUBLISH: tournament % has published_by but no published_at', v_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_tournament_details_state() FROM PUBLIC, anon, authenticated;

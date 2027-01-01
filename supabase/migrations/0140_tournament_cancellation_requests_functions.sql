-- =============================================================================
-- tournament_cancellation_requests: functions (#1186)
-- review_tournament_cancellation comes with refunds (#1114).
-- =============================================================================

-- Whether registration is paused, as a PostgREST computed field on
-- tournaments (`tournaments?select=name,registration_paused`): a cancellation
-- request is waiting for review (#1186). If it is approved, everyone who
-- entered meanwhile would have to be refunded. registration_closed_at stays as
-- it is: it holds the organizer's own closing time, which applies again if the
-- request is rejected. It doesn't say why. SECURITY DEFINER, so it reads the
-- requests past their RLS.
CREATE FUNCTION registration_paused(tournaments)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM tournament_cancellation_requests
    WHERE tournament_id = $1.id
      AND status = 'pending'
  );
$$;

REVOKE EXECUTE ON FUNCTION registration_paused(tournaments) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registration_paused(tournaments) TO anon, authenticated, service_role;

-- guard_registration_paused, on checkout_attempts (0156), so it holds for
-- anything that starts one. start_checkout inserts the attempt while it holds
-- the tournament's row lock, and filing a request takes a key-share lock on the
-- same row, so one always waits for the other. An attempt started before the
-- request isn't touched: it can still be paid and settled.
CREATE FUNCTION guard_registration_paused()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM tournament_cancellation_requests
    WHERE tournament_id = NEW.tournament_id
      AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'REGISTRATION_PAUSED: registration for tournament % is paused', NEW.tournament_id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION guard_registration_paused() FROM PUBLIC, anon, authenticated;

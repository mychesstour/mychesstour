-- =============================================================================
-- 508 — Registration is paused while a cancellation request waits (#1186)
--
-- If the request is approved, everyone who entered meanwhile has to be
-- refunded. registration_closed_at stays as it is: it holds the organizer's own
-- closing time, which applies again if the request is rejected.
--
-- The refusal is a trigger on checkout_attempts, so it holds for anything that
-- starts one. start_checkout inserts the attempt while it holds the
-- tournament's row lock, and filing a request takes a key-share lock on the
-- same row, so one always waits for the other. An attempt started before the
-- request isn't touched: it can still be paid and settled.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- Whether registration is paused, as a PostgREST computed field on
-- tournaments (`tournaments?select=name,registration_paused`). It doesn't say
-- why. SECURITY DEFINER, so it reads the requests past their RLS.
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

CREATE TRIGGER guard_registration_paused
  BEFORE INSERT ON checkout_attempts
  FOR EACH ROW EXECUTE FUNCTION guard_registration_paused();

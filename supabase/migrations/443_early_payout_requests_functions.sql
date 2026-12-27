-- =============================================================================
-- early_payout_requests: functions (#1116)
-- early_payout_problem calls tournament_payout_block_reason and
-- payout_recipient_problem (#1118), reads payouts (#1118) and calls
-- early_payout_cap (#1119); PL/pgSQL resolves them when it runs.
-- =============================================================================

-- Why an early payout cannot be requested (or approved) for this tournament
-- right now, or NULL if it can. One definition shared by
-- request_early_payout, review_payout_request and the organizer's payout
-- overview, so the dashboard explains a refusal before the organizer hits
-- it. In order:
--   tournament_not_found, tournament_cancelled, tournament_not_published
--   tournament_ended         what is left goes out in the automatic payout;
--                            this also stops a failed transfer's retry
--   beneficiary_set          third-party payouts are final-only: the
--                            organizing org would owe the claw-back on money
--                            that went elsewhere
--   cancellation_pending, refund_pending, …  (tournament_payout_block_reason)
--   organization_not_approved, …             (payout_recipient_problem)
--   early_payout_limit_reached   both request_seq slots are held (a request
--                                not rejected holds its slot, even after a
--                                failed transfer)
--   early_payout_in_flight       another request awaits review, or an
--                                earlier request's transfer is pending or
--                                processing
--   nothing_payable_early        the cap is below the minimum payout
-- p_exclude_request_id is the request under review: its own slot,
-- reservation and liveness don't count against it.
CREATE FUNCTION early_payout_problem(
  p_tournament_id      uuid,
  p_exclude_request_id integer DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- Mirrors MIN_PAYOUT_CENTS in src/services/payouts/constants.ts.
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_problem    text;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id;

  IF NOT FOUND THEN
    RETURN 'tournament_not_found';
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RETURN 'tournament_cancelled';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RETURN 'tournament_not_published';
  END IF;
  IF tournament_end_instant(p_tournament_id) <= now() THEN
    RETURN 'tournament_ended';
  END IF;
  IF EXISTS (SELECT 1 FROM tournament_details
             WHERE tournament_id = p_tournament_id
               AND beneficiary_organization_id IS NOT NULL) THEN
    RETURN 'beneficiary_set';
  END IF;

  v_problem := tournament_payout_block_reason(p_tournament_id);
  IF v_problem IS NOT NULL THEN
    RETURN v_problem;
  END IF;

  v_problem := payout_recipient_problem(v_tournament.organization_id);
  IF v_problem IS NOT NULL THEN
    RETURN v_problem;
  END IF;

  IF (
    SELECT count(*)
    FROM early_payout_requests r
    WHERE r.tournament_id = p_tournament_id
      AND r.status <> 'rejected'
      AND r.id IS DISTINCT FROM p_exclude_request_id
  ) >= 2 THEN
    RETURN 'early_payout_limit_reached';
  END IF;

  IF EXISTS (
    SELECT 1 FROM early_payout_requests r
    WHERE r.tournament_id = p_tournament_id
      AND r.status = 'pending'
      AND r.id IS DISTINCT FROM p_exclude_request_id
  ) OR EXISTS (
    SELECT 1 FROM payouts p
    WHERE p.tournament_id = p_tournament_id
      AND p.early_payout_request_id IS NOT NULL
      AND p.early_payout_request_id IS DISTINCT FROM p_exclude_request_id
      AND p.status IN ('pending', 'processing')
  ) THEN
    RETURN 'early_payout_in_flight';
  END IF;

  IF (SELECT c.cap_cents FROM early_payout_cap(p_tournament_id, p_exclude_request_id) c) < c_min_payout_cents THEN
    RETURN 'nothing_payable_early';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION early_payout_problem(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION early_payout_problem(uuid, integer) TO service_role;

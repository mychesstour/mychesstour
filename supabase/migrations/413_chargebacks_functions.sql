-- =============================================================================
-- chargebacks: functions (#1113)
-- =============================================================================

-- An admin closes an open chargeback as lost: the dispute is final and the
-- booked loss stands, it stops blocking payouts, and the players' seats are
-- free again (charged_back_registrations). Returns NULL on
-- success, else 'not_found' or 'not_open'. Takes the tournament row lock
-- first, as the payout paths do.
CREATE FUNCTION close_chargeback(p_chargeback_id integer, p_admin_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cb chargebacks;
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.chargeback.close');
  PERFORM 1 FROM tournaments
  WHERE id = (SELECT tournament_id FROM chargebacks WHERE id = p_chargeback_id) FOR UPDATE;
  SELECT * INTO v_cb FROM chargebacks WHERE id = p_chargeback_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_cb.status <> 'open' THEN
    RETURN 'not_open';
  END IF;
  UPDATE chargebacks
  SET status = 'lost', resolved_at = now(), resolved_by = p_admin_id
  WHERE id = p_chargeback_id;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION close_chargeback(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION close_chargeback(integer, uuid) TO service_role;

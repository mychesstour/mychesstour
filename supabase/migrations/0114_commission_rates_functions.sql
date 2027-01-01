-- =============================================================================
-- commission_rates: functions (#1101)
-- Platform admins schedule and cancel changes through the two functions
-- below, which check the acting admin's permission themselves so no API path
-- can get around it.
-- =============================================================================

-- The lowest a paid entry can cost, in sen: RM5. The one definition: an entry
-- fee and its early-bird price can't be lower (0125), and a plan's minimum
-- commission can't be higher, so commission never exceeds the fee it comes out
-- of. Lower it only once every plan's minimum is at or under the new value.
-- MIN_PAID_FEE_CENTS (src/lib/tournaments/entry-fees.ts) must match.
CREATE FUNCTION min_paid_entry_cents()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT 500;
$$;

-- A plan's commission terms (the change row: rate and min_cents) in effect
-- at a moment. A cancelled change never took effect (cancel_commission_change
-- refuses one that has), so it is skipped at every moment. NULL when the plan
-- has no change effective by then.
CREATE FUNCTION commission_rate_at(p_plan pricing_plan, p_at timestamptz)
RETURNS commission_rates
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT *
  FROM commission_rates
  WHERE plan = p_plan
    AND cancelled_at IS NULL
    AND effective_at <= p_at
  ORDER BY effective_at DESC, created_at DESC
  LIMIT 1;
$$;

-- An admin schedules a change to one plan's rate and minimum (#856). An
-- effective_at in the past (or NULL) means now. Errors:
--   COMMISSION_FORBIDDEN (42501)          p_admin_id lacks
--                                         platform.commission.schedule
--   INVALID_COMMISSION_RATE (22023)       rate outside 0–99.99 or more than
--                                         2 decimals, or a minimum that is
--                                         negative or over min_paid_entry_cents()
--   COMMISSION_CHANGE_PENDING (P0001)     the plan already has a change not
--                                         yet in effect; cancel it first
--   COMMISSION_RATE_UNCHANGED (P0001)     same rate and minimum as now
--   COMMISSION_INCREASE_TOO_SOON (P0001)  a higher rate or minimum taking
--                                         effect within 90 days (90 × 24h)
-- Locks the table so two admins can't both pass the pending check.
CREATE FUNCTION schedule_commission_change(
  p_plan         pricing_plan,
  p_rate         numeric,
  p_min_cents    integer,
  p_effective_at timestamptz,
  p_admin_id     uuid
)
RETURNS commission_rates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pending   commission_rates;
  v_current   commission_rates;
  v_effective timestamptz;
  v_row       commission_rates;
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.commission.schedule', 'COMMISSION_FORBIDDEN');
  IF p_plan IS NULL
     OR p_rate IS NULL OR p_rate < 0 OR p_rate > 99.99 OR p_rate <> round(p_rate, 2)
     OR p_min_cents IS NULL OR p_min_cents < 0 OR p_min_cents > min_paid_entry_cents() THEN
    RAISE EXCEPTION 'INVALID_COMMISSION_RATE: a plan, a rate from 0 to 99.99 with at most 2 decimal places and a minimum from 0 to % sen are required, got % / % / %',
      min_paid_entry_cents(), p_plan, p_rate, p_min_cents
      USING ERRCODE = '22023';
  END IF;

  LOCK TABLE commission_rates IN SHARE ROW EXCLUSIVE MODE;

  SELECT * INTO v_pending
  FROM commission_rates
  WHERE plan = p_plan
    AND cancelled_at IS NULL
    AND effective_at > now()
  ORDER BY effective_at
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_PENDING: % changes to % (minimum % sen) at %; cancel it first',
      p_plan, v_pending.rate, v_pending.min_cents, v_pending.effective_at
      USING ERRCODE = 'P0001';
  END IF;

  v_effective := GREATEST(COALESCE(p_effective_at, now()), now());
  v_current   := commission_rate_at(p_plan, now());

  IF p_rate = v_current.rate AND p_min_cents = v_current.min_cents THEN
    RAISE EXCEPTION 'COMMISSION_RATE_UNCHANGED: % is already % with a % sen minimum',
      p_plan, v_current.rate, v_current.min_cents
      USING ERRCODE = 'P0001';
  END IF;
  IF (p_rate > v_current.rate OR p_min_cents > v_current.min_cents)
     AND v_effective < now() + interval '90 days' THEN
    RAISE EXCEPTION 'COMMISSION_INCREASE_TOO_SOON: an increase on % can take effect no earlier than %',
      p_plan, now() + interval '90 days'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO commission_rates (plan, rate, min_cents, effective_at, created_by)
  VALUES (p_plan, p_rate, p_min_cents, v_effective, p_admin_id)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

REVOKE EXECUTE ON FUNCTION schedule_commission_change(pricing_plan, numeric, integer, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION schedule_commission_change(pricing_plan, numeric, integer, timestamptz, uuid) TO service_role;

-- An admin cancels a change that hasn't taken effect yet. Errors:
--   COMMISSION_FORBIDDEN (42501)                 p_admin_id lacks
--                                                platform.commission.cancel
--   (P0002)                                      no such change
--   COMMISSION_CHANGE_ALREADY_CANCELLED (P0001)  cancelled before
--   COMMISSION_CHANGE_IN_EFFECT (P0001)          already in effect; schedule
--                                                a new change instead
CREATE FUNCTION cancel_commission_change(p_change_id smallint, p_admin_id uuid)
RETURNS commission_rates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row commission_rates;
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.commission.cancel', 'COMMISSION_FORBIDDEN');
  SELECT * INTO v_row FROM commission_rates WHERE id = p_change_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commission change % not found', p_change_id USING ERRCODE = 'P0002';
  END IF;
  IF v_row.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_ALREADY_CANCELLED: the change to % on % was cancelled at %',
      v_row.rate, v_row.plan, v_row.cancelled_at
      USING ERRCODE = 'P0001';
  END IF;
  IF v_row.effective_at <= now() THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_IN_EFFECT: the change to % on % took effect at %; schedule a new change instead',
      v_row.rate, v_row.plan, v_row.effective_at
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE commission_rates
  SET cancelled_at = now(),
      cancelled_by = p_admin_id
  WHERE id = p_change_id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

REVOKE EXECUTE ON FUNCTION cancel_commission_change(smallint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION cancel_commission_change(smallint, uuid) TO service_role;

-- =============================================================================
-- payments: functions (#1112)
-- =============================================================================

-- An entry's gross, commission and organizer share. The player pays the fee
-- and nothing more; the commission comes out of the organizer's share:
--   platform_fee = max(min_cents, floor(amount * rate / 100)), 0 when free
--   gross        = amount
--   net          = amount - platform_fee
-- rate and min_cents are the tournament's fixed terms (tournament_details).
-- A paid entry is at least RM5 (chk_tournament_entry_fees_amount) and the
-- minimum is RM2 today, so net stays positive.
CREATE FUNCTION compute_registration_amounts(
  p_amount_cents         integer,
  p_commission_rate      numeric,
  p_commission_min_cents integer,
  OUT platform_fee_cents integer,
  OUT gross_amount_cents integer,
  OUT net_amount_cents   integer
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  platform_fee_cents := CASE
    WHEN p_amount_cents = 0 THEN 0
    ELSE GREATEST(p_commission_min_cents,
                  FLOOR(p_amount_cents::numeric * p_commission_rate / 100)::integer)
  END;
  gross_amount_cents := p_amount_cents;
  net_amount_cents   := p_amount_cents - platform_fee_cents;
END;
$$;

-- The seats a tournament has given out: confirmed registrations, plus holds:
-- a registration whose current line is on a pending checkout attempt that
-- hasn't reached its due_at. The one definition of "taken", shared by the
-- capacity guard (assert_tournament_capacity) and the capacity floor
-- (guard_tournament_seats_taken). p_exclude_registration_id lets a resume
-- ignore its own row. Counts without locking: callers hold the tournament
-- row lock first.
CREATE FUNCTION count_taken_seats(
  p_tournament_id           uuid,
  p_exclude_registration_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COUNT(*)::integer
  FROM registrations r
  LEFT JOIN payments p          ON p.id = r.current_payment_id
  LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = p_tournament_id
    AND (
      r.status = 'confirmed'
      OR (
        r.status = 'pending_payment'
        AND a.status = 'pending'
        AND a.due_at > now()
      )
    )
    AND (p_exclude_registration_id IS NULL OR r.id <> p_exclude_registration_id);
$$;

REVOKE EXECUTE ON FUNCTION count_taken_seats(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION count_taken_seats(uuid, uuid) TO service_role;

-- CHIP emits no expiry webhook, so an abandoned checkout never ends on its
-- own. Cancels pending_payment registrations whose checkout hold has lapsed
-- (payment_expired), scoped to one registration, one tournament or one
-- player (so read paths only sweep what they display); unscoped it is the
-- cron backstop. A cart's lines share one attempt, so they lapse together.
-- Leaves the attempt pending so a late paid webhook can still rescue the
-- registration. SKIP LOCKED so concurrent callers don't block. Returns the
-- expired registration ids.
CREATE FUNCTION expire_stale_pending_payments(
  p_tournament_id   uuid DEFAULT NULL,
  p_registration_id uuid DEFAULT NULL,
  p_player_id       uuid DEFAULT NULL
)
RETURNS TABLE (registration_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH seed AS (
    SELECT r.id, p.checkout_attempt_id
    FROM registrations r
    LEFT JOIN payments p          ON p.id = r.current_payment_id
    LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
    WHERE r.status = 'pending_payment'
      AND (a.due_at IS NULL OR a.due_at <= now())
      AND (p_tournament_id   IS NULL OR r.tournament_id = p_tournament_id)
      AND (p_registration_id IS NULL OR r.id            = p_registration_id)
      AND (p_player_id       IS NULL OR r.player_id     = p_player_id)
  ),
  stale AS (
    SELECT r.id
    FROM registrations r
    LEFT JOIN payments p          ON p.id = r.current_payment_id
    LEFT JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
    WHERE r.status = 'pending_payment'
      AND (a.due_at IS NULL OR a.due_at <= now())
      AND (
        r.id IN (SELECT s.id FROM seed s)
        OR r.current_payment_id IN (
          SELECT p2.id
          FROM payments p2
          WHERE p2.checkout_attempt_id IN (
            SELECT s.checkout_attempt_id FROM seed s WHERE s.checkout_attempt_id IS NOT NULL
          )
        )
      )
    FOR UPDATE OF r SKIP LOCKED
  )
  UPDATE registrations r
    SET status              = 'cancelled',
        cancelled_at        = now(),
        cancellation_reason = 'payment_expired'
    FROM stale
    WHERE r.id = stale.id
    RETURNING r.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION expire_stale_pending_payments(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION expire_stale_pending_payments(uuid, uuid, uuid) TO service_role;

-- Deletes audit rows past retention (audit_log_retention) in batches, dry
-- run by default (cron). Financial tables are never pruned: a retention row
-- for one of them is a bug and raises. A never-paid registration's history
-- goes 30 days after its tournament's registration closed, unless any of
-- its lines is on a paid checkout attempt.
CREATE FUNCTION prune_audit_logs(p_dry_run boolean DEFAULT true, p_limit integer DEFAULT 5000)
RETURNS TABLE (audited_table text, eligible bigint, deleted bigint)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_never_pruned constant text[] := ARRAY[
    'payments', 'checkout_attempts', 'refunds', 'chargebacks', 'ledger',
    'payouts', 'early_payout_requests', 'send_budget_requests',
    'organization_bank_accounts', 'organization_pricing_plans', 'commission_rates',
    'tournaments', 'tournament_details', 'tournament_entry_fees',
    'tournament_cancellation_requests', 'tournament_reschedule_requests',
    'tournament_reschedule_responses'
  ];
  v_policy record;
  v_cutoff timestamptz;
  v_budget integer;
BEGIN
  IF p_dry_run IS NULL THEN
    RAISE EXCEPTION 'DRY_RUN_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'LIMIT_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  v_budget := p_limit;

  FOR v_policy IN SELECT * FROM audit_log_retention() ORDER BY 1 LOOP
    IF v_policy.audited_table = ANY (c_never_pruned) THEN
      RAISE EXCEPTION 'RETENTION_POLICY_COVERS_FINANCIAL_TABLE'
        USING ERRCODE = 'P0001', DETAIL = v_policy.audited_table;
    END IF;
    IF v_policy.scope NOT IN ('all', 'never_paid')
       OR (v_policy.scope = 'never_paid' AND v_policy.audited_table <> 'registrations') THEN
      RAISE EXCEPTION 'UNKNOWN_RETENTION_SCOPE'
        USING ERRCODE = 'P0001', DETAIL = v_policy.audited_table || ': ' || v_policy.scope;
    END IF;

    v_cutoff := now() - v_policy.keep_for;
    audited_table := v_policy.audited_table;
    deleted := 0;

    IF v_policy.scope = 'all' THEN
      SELECT count(*) INTO eligible
      FROM audit_logs a
      WHERE a.table_name = v_policy.audited_table
        AND a.created_at < v_cutoff;

      IF NOT p_dry_run AND v_budget > 0 AND eligible > 0 THEN
        DELETE FROM audit_logs d
        WHERE d.id IN (
          SELECT a.id
          FROM audit_logs a
          WHERE a.table_name = v_policy.audited_table
            AND a.table_name <> ALL (c_never_pruned)
            AND a.created_at < v_cutoff
          ORDER BY a.created_at
          LIMIT v_budget
        );
        GET DIAGNOSTICS deleted = ROW_COUNT;
      END IF;
    ELSE
      SELECT count(*) INTO eligible
      FROM audit_logs a
      JOIN registrations r ON r.id::text = a.record_id
      JOIN tournaments t ON t.id = r.tournament_id
      WHERE a.table_name = 'registrations'
        AND a.created_at < v_cutoff
        AND COALESCE(t.registration_closed_at, t.registration_deadline) < v_cutoff
        AND r.status <> 'confirmed'
        AND NOT EXISTS (
          SELECT 1 FROM payments p
          JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
          WHERE p.registration_id = r.id AND c.status = 'paid'
        );

      IF NOT p_dry_run AND v_budget > 0 AND eligible > 0 THEN
        DELETE FROM audit_logs d
        WHERE d.id IN (
          SELECT a.id
          FROM audit_logs a
          JOIN registrations r ON r.id::text = a.record_id
          JOIN tournaments t ON t.id = r.tournament_id
          WHERE a.table_name = 'registrations'
            AND a.table_name <> ALL (c_never_pruned)
            AND a.created_at < v_cutoff
            AND COALESCE(t.registration_closed_at, t.registration_deadline) < v_cutoff
            AND r.status <> 'confirmed'
            AND NOT EXISTS (
              SELECT 1 FROM payments p
              JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
              WHERE p.registration_id = r.id AND c.status = 'paid'
            )
          ORDER BY a.created_at
          LIMIT v_budget
          FOR UPDATE OF r SKIP LOCKED
        );
        GET DIAGNOSTICS deleted = ROW_COUNT;
      END IF;
    END IF;

    v_budget := v_budget - deleted;

    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION prune_audit_logs(boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION prune_audit_logs(boolean, integer) TO service_role;

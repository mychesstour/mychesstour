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

-- Whether a line's money went back through a chargeback that hasn't been
-- reversed. Nothing more is owed on it, so no refund is queued or sent for
-- it. PL/pgSQL, because ledger comes in a later file.
CREATE FUNCTION is_payment_charged_back(p_payment_id bigint)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1
    FROM ledger l
    JOIN chargebacks c ON c.id = l.chargeback_id
    WHERE l.payment_id = p_payment_id
      AND l.type = 'chargeback'
      AND c.status <> 'reversed'
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION is_payment_charged_back(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION is_payment_charged_back(bigint) TO service_role;

-- The seats a tournament has given out: confirmed registrations, plus holds:
-- a registration whose current line is on a pending checkout attempt that
-- hasn't reached its due_at. A chargeback closed as lost frees the seat
-- (charged_back_registrations). The one definition of "taken", shared by the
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
      (
        r.status = 'confirmed'
        AND NOT EXISTS (
          SELECT 1 FROM charged_back_registrations(ARRAY[p_tournament_id]) c
          WHERE c.registration_id = r.id AND c.dispute_lost
        )
      )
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

-- Whether a registration was ever confirmed: it has a line on a paid checkout
-- attempt. A free entry settles as paid too, so it counts. The registration
-- itself can't say, because a later cancellation clears confirmed_at. Decides
-- how long its audit rows are kept.
CREATE FUNCTION registration_was_paid(p_registration_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM payments p
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    WHERE p.registration_id = p_registration_id
      AND c.status = 'paid'
  );
$$;

REVOKE EXECUTE ON FUNCTION registration_was_paid(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION registration_was_paid(uuid) TO service_role;

-- Deletes audit rows past retention (audit_log_retention) in batches, dry
-- run by default (cron): 7 years for money, 1 year for the rest.
-- registrations has two rows in the policy. 'unpaid' takes the history of a
-- registration that was never confirmed, once its tournament's registration has
-- closed; it locks the registration, so one being settled right now is
-- skipped. 'paid' takes the rest, and history whose registration is gone.
CREATE FUNCTION prune_audit_logs(p_dry_run boolean DEFAULT true, p_limit integer DEFAULT 5000)
RETURNS TABLE (audited_table text, eligible bigint, deleted bigint)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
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

  FOR v_policy IN SELECT * FROM audit_log_retention() ORDER BY 1, 3 LOOP
    IF v_policy.scope NOT IN ('all', 'paid', 'unpaid')
       OR (v_policy.scope <> 'all') <> (v_policy.audited_table = 'registrations') THEN
      RAISE EXCEPTION 'UNKNOWN_RETENTION_SCOPE'
        USING ERRCODE = 'P0001', DETAIL = v_policy.audited_table || ': ' || v_policy.scope;
    END IF;

    v_cutoff := now() - v_policy.keep_for;
    audited_table := v_policy.audited_table;
    deleted := 0;

    IF v_policy.scope = 'unpaid' THEN
      SELECT count(*) INTO eligible
      FROM audit_logs a
      JOIN registrations r ON r.id::text = a.record_id
      JOIN tournaments t ON t.id = r.tournament_id
      WHERE a.table_name = 'registrations'
        AND a.created_at < v_cutoff
        AND COALESCE(t.registration_closed_at, t.registration_deadline) < now()
        AND NOT registration_was_paid(r.id);

      IF NOT p_dry_run AND v_budget > 0 AND eligible > 0 THEN
        DELETE FROM audit_logs d
        WHERE d.id IN (
          SELECT a.id
          FROM audit_logs a
          JOIN registrations r ON r.id::text = a.record_id
          JOIN tournaments t ON t.id = r.tournament_id
          WHERE a.table_name = 'registrations'
            AND a.created_at < v_cutoff
            AND COALESCE(t.registration_closed_at, t.registration_deadline) < now()
            AND NOT registration_was_paid(r.id)
          ORDER BY a.created_at
          LIMIT v_budget
          FOR UPDATE OF r SKIP LOCKED
        );
        GET DIAGNOSTICS deleted = ROW_COUNT;
      END IF;
    ELSE
      SELECT count(*) INTO eligible
      FROM audit_logs a
      WHERE a.table_name = v_policy.audited_table
        AND a.created_at < v_cutoff
        AND (   v_policy.scope = 'all'
             OR NOT EXISTS (
               SELECT 1 FROM registrations r
               WHERE r.id::text = a.record_id AND NOT registration_was_paid(r.id)
             ));

      IF NOT p_dry_run AND v_budget > 0 AND eligible > 0 THEN
        DELETE FROM audit_logs d
        WHERE d.id IN (
          SELECT a.id
          FROM audit_logs a
          WHERE a.table_name = v_policy.audited_table
            AND a.created_at < v_cutoff
            AND (   v_policy.scope = 'all'
                 OR NOT EXISTS (
                   SELECT 1 FROM registrations r
                   WHERE r.id::text = a.record_id AND NOT registration_was_paid(r.id)
                 ))
          ORDER BY a.created_at
          LIMIT v_budget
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

-- Account deletion: the audit history (#503). Deleting an account doesn't
-- reach audit_logs: every write to the account's rows left a full snapshot
-- behind. The purge, 30 days after deleted_at, ends by calling this, LAST, in
-- the same transaction as the delete (the delete itself writes a snapshot).
--   1. The person's rows in every table audit_log_retention keeps 1 year are
--      deleted now, whatever their age: their account, player, OKU, staff
--      and role rows; guardianships, handovers and profile claims they were
--      part of; helper invitations they sent or that reached their mailbox;
--      organization invitations that reached it; and registrations that
--      were never confirmed.
--   2. Their money rows stay their 7 years. Those hold ids, amounts, states
--      and times, which survive; the one personal value, the CHIP payment
--      link on checkout_attempts, becomes '[anonymised]'. That is an
--      allowlist, so a column added later is anonymised by default.
--   3. Rows they authored about someone else's record (an organization they
--      edited) stay, without their id. Money rows keep changed_by: once the
--      account is gone the foreign key clears it.
-- p_user_id is a deleted account, or a deleted player with no account (a
-- dependent): the ids never collide, so one argument serves both. It refuses
-- a live account or player, so it can't erase a live history by mistake.
-- Re-running it is safe; a second call reports zero rows.
CREATE FUNCTION purge_account_audit_logs(p_user_id uuid)
RETURNS TABLE (rows_deleted integer, rows_anonymised integer, changed_by_cleared integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_keep_checkout constant text[] := ARRAY[
    'id', 'tournament_id', 'payer_user_id', 'status', 'total_gross_cents', 'currency',
    'chip_purchase_id', 'payment_method', 'due_at', 'paid_at', 'created_at'
  ];
  v_mailboxes text[];
  v_players   text[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'USER_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM users WHERE id = p_user_id AND deleted_at IS NULL)
     OR EXISTS (SELECT 1 FROM players WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'USER_NOT_DELETED'
      USING ERRCODE = 'P0001',
            DETAIL  = 'Delete the users or players row, or set deleted_at, before purging its audit history.';
  END IF;

  -- Every mailbox the account has had, while the users snapshots still say.
  SELECT array_agg(DISTINCT canonical_email(e.email)) INTO v_mailboxes
  FROM (
    SELECT a.old_data ->> 'email' AS email
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT a.new_data ->> 'email'
      FROM audit_logs a WHERE a.table_name = 'users' AND a.record_id = p_user_id::text
    UNION ALL
    SELECT u.email FROM users u WHERE u.id = p_user_id
  ) e
  WHERE e.email IS NOT NULL;

  -- The player rows the account held, found through the snapshots: the row
  -- itself is gone with the account. For a dependent, the player is
  -- p_user_id itself.
  SELECT COALESCE(array_agg(DISTINCT a.record_id), '{}') INTO v_players
  FROM audit_logs a
  WHERE a.table_name = 'players'
    AND (   a.record_id = p_user_id::text
         OR p_user_id::text IN (a.old_data ->> 'user_id', a.new_data ->> 'user_id'));

  DELETE FROM audit_logs a
  WHERE (a.table_name IN ('users', 'user_global_roles', 'organization_staff')
         AND a.record_id = p_user_id::text)
     OR (a.table_name IN ('players', 'player_details', 'oku_verifications')
         AND a.record_id = ANY (v_players))
     OR (a.table_name IN ('guardianships', 'account_handover')
         AND (   p_user_id::text IN (a.old_data ->> 'guardian_user_id', a.new_data ->> 'guardian_user_id',
                                     a.old_data ->> 'auth_user_id', a.new_data ->> 'auth_user_id')
              OR a.old_data ->> 'dependent_player_id' = ANY (v_players)
              OR a.new_data ->> 'dependent_player_id' = ANY (v_players)))
     OR (a.table_name = 'helper_invitations'
         AND (   p_user_id::text IN (a.old_data ->> 'player_user_id', a.new_data ->> 'player_user_id')
              OR canonical_email(COALESCE(a.new_data, a.old_data) ->> 'target_email') = ANY (v_mailboxes)))
     OR (a.table_name = 'profile_claim_requests'
         AND (   p_user_id::text IN (a.old_data ->> 'user_id', a.new_data ->> 'user_id')
              OR a.old_data ->> 'player_id' = ANY (v_players)
              OR a.new_data ->> 'player_id' = ANY (v_players)))
     OR (a.table_name = 'organization_invitations'
         AND canonical_email(COALESCE(a.new_data, a.old_data) ->> 'email') = ANY (v_mailboxes))
     OR (a.table_name = 'registrations'
         AND (   a.old_data ->> 'player_id' = ANY (v_players)
              OR a.new_data ->> 'player_id' = ANY (v_players))
         AND NOT registration_was_paid(a.record_id::uuid));
  GET DIAGNOSTICS rows_deleted = ROW_COUNT;

  UPDATE audit_logs a
  SET old_data = anonymise_jsonb_except(a.old_data, c_keep_checkout),
      new_data = anonymise_jsonb_except(a.new_data, c_keep_checkout)
  WHERE a.table_name = 'checkout_attempts'
    AND p_user_id::text IN (a.old_data ->> 'payer_user_id', a.new_data ->> 'payer_user_id')
    AND (   a.old_data IS DISTINCT FROM anonymise_jsonb_except(a.old_data, c_keep_checkout)
         OR a.new_data IS DISTINCT FROM anonymise_jsonb_except(a.new_data, c_keep_checkout));
  GET DIAGNOSTICS rows_anonymised = ROW_COUNT;

  UPDATE audit_logs a
  SET changed_by = NULL
  WHERE a.changed_by = p_user_id
    AND a.table_name NOT IN (
      SELECT r.audited_table FROM audit_log_retention() r WHERE r.keep_for >= interval '7 years'
    );
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION purge_account_audit_logs(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION purge_account_audit_logs(uuid) TO service_role;

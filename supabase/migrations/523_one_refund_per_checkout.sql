-- =============================================================================
-- One CHIP refund per checkout (#1258, ADR 0044)
--
-- Each player's refund used to be sent to CHIP on its own, so one payment for
-- four players was refunded four times. checkout_refunds is the refund we ask
-- CHIP for: one per checkout, for every player it refunds. It holds when the
-- refund was sent, failed and settled, and CHIP's id for it. A refunds row
-- stays per player, because the ledger, payouts, the organizer and the player
-- need each player's amount, and points at its checkout_refunds row.
--
-- The amount isn't stored. claim_refund_fire adds it up when the refund is
-- sent, so a line charged back after the refund was queued is left out.
-- =============================================================================

CREATE TABLE checkout_refunds (
  id                  integer GENERATED ALWAYS AS IDENTITY,
  checkout_attempt_id uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_fired_at       timestamptz,
  chip_refund_id      varchar(255),
  failed_at           timestamptz,
  processed_at        timestamptz,

  CONSTRAINT checkout_refunds_pkey PRIMARY KEY (id),
  CONSTRAINT checkout_refunds_checkout_attempt_id_fkey FOREIGN KEY (checkout_attempt_id)
    REFERENCES checkout_attempts(id) ON DELETE RESTRICT
);

CREATE INDEX idx_checkout_refunds_checkout_attempt ON checkout_refunds (checkout_attempt_id);

-- ---- existing refunds: each gets its own, under the same id -----------------

ALTER TABLE refunds DISABLE TRIGGER USER;

ALTER TABLE refunds ADD COLUMN checkout_refund_id integer;

INSERT INTO checkout_refunds (id, checkout_attempt_id, created_at, last_fired_at, chip_refund_id, failed_at, processed_at)
OVERRIDING SYSTEM VALUE
SELECT rf.id, p.checkout_attempt_id, rf.created_at, rf.last_fired_at, rf.chip_refund_id, rf.failed_at, rf.processed_at
FROM refunds rf
JOIN payments p ON p.id = rf.payment_id;

SELECT setval(pg_get_serial_sequence('checkout_refunds', 'id'), max(id)) FROM checkout_refunds HAVING max(id) IS NOT NULL;

UPDATE refunds SET checkout_refund_id = id;

ALTER TABLE refunds ENABLE TRIGGER USER;

ALTER TABLE refunds
  ALTER COLUMN checkout_refund_id SET NOT NULL,
  ADD CONSTRAINT refunds_checkout_refund_id_fkey FOREIGN KEY (checkout_refund_id)
    REFERENCES checkout_refunds(id) ON DELETE RESTRICT,
  DROP COLUMN chip_refund_id,
  DROP COLUMN processed_at,
  DROP COLUMN failed_at,
  DROP COLUMN last_fired_at;

CREATE INDEX idx_refunds_checkout_refund ON refunds (checkout_refund_id);

-- ---- access -----------------------------------------------------------------

ALTER TABLE checkout_refunds ENABLE ROW LEVEL SECURITY;

-- The subquery is under the caller's own access to refunds, so this follows
-- the policies there.
CREATE POLICY "Viewers of a refund can view its checkout refund"
ON checkout_refunds FOR SELECT
USING (EXISTS (
  SELECT 1 FROM refunds rf
  WHERE rf.checkout_refund_id = checkout_refunds.id
));

-- ---- audit ------------------------------------------------------------------

-- As in 213, plus the organization of a row that only names its checkout.

CREATE OR REPLACE FUNCTION audit_trigger_func()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_record_id  text;
  v_org_id     uuid;
  v_old        jsonb;
  v_new        jsonb;
  v_row        jsonb;
  v_changed_by uuid;
  v_pk_col     text := COALESCE(TG_ARGV[0], 'id');
  v_claims     jsonb := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  v_headers    jsonb;
  v_actor      text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old := to_jsonb(OLD);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new := to_jsonb(NEW);
  END IF;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'registrations'
     AND (v_old - 'current_payment_id') = (v_new - 'current_payment_id') THEN
    RETURN NEW;
  END IF;

  v_row := COALESCE(v_new, v_old);
  v_record_id := v_row ->> v_pk_col;

  IF TG_TABLE_NAME = 'organizations' THEN
    v_org_id := v_record_id::uuid;
  ELSIF v_row ? 'organization_id' THEN
    v_org_id := (v_row ->> 'organization_id')::uuid;
  ELSIF v_row ? 'tournament_id' THEN
    SELECT t.organization_id INTO v_org_id
    FROM tournaments t
    WHERE t.id = (v_row ->> 'tournament_id')::uuid;
  ELSIF v_row ? 'registration_id' THEN
    SELECT t.organization_id INTO v_org_id
    FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.id = (v_row ->> 'registration_id')::uuid;
  ELSIF v_row ? 'checkout_attempt_id' THEN
    SELECT t.organization_id INTO v_org_id
    FROM checkout_attempts c JOIN tournaments t ON t.id = c.tournament_id
    WHERE c.id = (v_row ->> 'checkout_attempt_id')::uuid;
  END IF;

  IF v_org_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = v_org_id) THEN
    v_org_id := NULL;
  END IF;

  v_old := redact_audit_snapshot(TG_TABLE_NAME, v_old);
  v_new := redact_audit_snapshot(TG_TABLE_NAME, v_new);

  IF v_claims ->> 'role' = 'service_role' THEN
    v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  END IF;

  SELECT u.id INTO v_changed_by
  FROM public.users u
  WHERE u.id = NULLIF(v_claims ->> 'sub', '')::uuid;

  IF v_changed_by IS NULL THEN
    v_actor := COALESCE(
      NULLIF(current_setting('app.audit_actor', true), ''),
      v_headers ->> 'x-audit-actor'
    );
    IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT u.id INTO v_changed_by FROM public.users u WHERE u.id = v_actor::uuid;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (table_name, record_id, action, changed_by, organization_id, context, old_data, new_data)
  VALUES (
    TG_TABLE_NAME,
    v_record_id,
    TG_OP::audit_action,
    v_changed_by,
    v_org_id,
    left(COALESCE(
      NULLIF(current_setting('app.audit_context', true), ''),
      NULLIF(v_headers ->> 'x-audit-context', ''),
      'trigger'
    ), 100),
    v_old,
    v_new
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON checkout_refunds
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

-- As in 403, keeping who changed a checkout refund, like the other money rows.

CREATE OR REPLACE FUNCTION purge_account_audit_logs(p_user_id uuid)
RETURNS TABLE (rows_deleted integer, rows_anonymised integer, changed_by_cleared integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_keep_checkout constant text[] := ARRAY[
    'id', 'tournament_id', 'payer_user_id', 'status', 'total_gross_cents', 'currency',
    'chip_purchase_id', 'payment_method', 'due_at', 'paid_at', 'created_at'
  ];
  c_money constant text[] := ARRAY[
    'chargebacks', 'checkout_attempts', 'checkout_refunds', 'commission_rates', 'early_payout_requests',
    'organization_bank_accounts', 'organization_pricing_plans', 'payments', 'payouts',
    'refunds', 'registrations', 'tournament_cancellation_requests', 'tournament_details',
    'tournament_entry_fees', 'tournament_prizes', 'tournament_reschedule_requests',
    'tournament_reschedule_responses', 'tournaments'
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
    AND a.table_name <> ALL (c_money);
  GET DIAGNOSTICS changed_by_cleared = ROW_COUNT;

  RETURN NEXT;
END;
$$;

-- ---- queueing ---------------------------------------------------------------

-- trg_refunds_attach: a refund queued without a checkout_refund_id joins the
-- refund of its checkout that hasn't been sent yet, or opens one. So every
-- place that queues refunds groups them the same way. The checkout is locked
-- so two of its players' refunds, queued at once, can't open one each.
-- A line that already has a refund gets that refund's row: the insert is about
-- to be skipped or refused by uq_refunds_per_payment, and must not leave an
-- empty checkout refund behind.
CREATE FUNCTION attach_checkout_refund()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_checkout_id uuid;
BEGIN
  SELECT c.id INTO v_checkout_id
  FROM payments p
  JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
  WHERE p.id = NEW.payment_id
  FOR NO KEY UPDATE OF c;

  SELECT rf.checkout_refund_id INTO NEW.checkout_refund_id
  FROM refunds rf WHERE rf.payment_id = NEW.payment_id;

  IF NEW.checkout_refund_id IS NULL THEN
    SELECT cr.id INTO NEW.checkout_refund_id
    FROM checkout_refunds cr
    WHERE cr.checkout_attempt_id = v_checkout_id
      AND cr.last_fired_at IS NULL
      AND cr.failed_at IS NULL
      AND cr.processed_at IS NULL
      AND cr.chip_refund_id IS NULL
    ORDER BY cr.id
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF NEW.checkout_refund_id IS NULL AND v_checkout_id IS NOT NULL THEN
    INSERT INTO checkout_refunds (checkout_attempt_id, created_at)
    VALUES (v_checkout_id, NEW.created_at)
    RETURNING id INTO NEW.checkout_refund_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION attach_checkout_refund() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_refunds_attach
  BEFORE INSERT ON refunds
  FOR EACH ROW WHEN (NEW.checkout_refund_id IS NULL)
  EXECUTE FUNCTION attach_checkout_refund();

-- As in 423, plus: the refund is part of its own checkout's refund.
CREATE OR REPLACE FUNCTION check_refund_line()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_checkout_id uuid;
BEGIN
  SELECT c.id INTO v_checkout_id
  FROM payments p
  JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
  WHERE p.id = NEW.payment_id
    AND c.status = 'paid'
    AND p.gross_amount_cents > 0;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFUND_LINE_NOT_PAID: refund % is for line %, which is not a paid line with an amount', NEW.id, NEW.payment_id
      USING ERRCODE = '23514';
  END IF;

  IF v_checkout_id IS DISTINCT FROM (
    SELECT cr.checkout_attempt_id FROM checkout_refunds cr WHERE cr.id = NEW.checkout_refund_id
  ) THEN
    RAISE EXCEPTION 'REFUND_WRONG_CHECKOUT: refund % is part of checkout refund %, which is for another checkout', NEW.id, NEW.checkout_refund_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER trg_refunds_line ON refunds;
CREATE CONSTRAINT TRIGGER trg_refunds_line
  AFTER INSERT OR UPDATE OF payment_id, checkout_refund_id ON refunds
  FOR EACH ROW EXECUTE FUNCTION check_refund_line();

-- ---- booked on the ledger ---------------------------------------------------

-- As in 473 (SECURITY DEFINER since 501), now also when the checkout refund is
-- stamped: it is processed exactly when every refund in it is booked.
CREATE OR REPLACE FUNCTION check_refund_booked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund_id          integer;
  v_checkout_refund_id integer;
  v_wrong              integer;
BEGIN
  IF TG_TABLE_NAME = 'ledger' THEN
    IF NEW.type <> 'refund' THEN
      RETURN NULL;
    END IF;
    v_refund_id := NEW.refund_id;
  ELSIF TG_TABLE_NAME = 'checkout_refunds' THEN
    v_checkout_refund_id := NEW.id;
  ELSE
    v_refund_id := NEW.id;
  END IF;

  SELECT rf.id INTO v_wrong
  FROM refunds rf
  JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
  LEFT JOIN ledger l ON l.type = 'refund' AND l.refund_id = rf.id
  WHERE (rf.id = v_refund_id OR rf.checkout_refund_id = v_checkout_refund_id)
    AND ((cr.processed_at IS NOT NULL) <> (l.id IS NOT NULL)
         OR (l.id IS NOT NULL
             AND (l.payment_id <> rf.payment_id OR l.created_at <> cr.processed_at)))
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'REFUND_NOT_BOOKED: refund % must be processed exactly when a refund entry for its line is booked at processed_at', v_wrong
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_refunds_booked
  AFTER INSERT OR UPDATE ON checkout_refunds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_refund_booked();

-- ---- sending and settling ---------------------------------------------------

DROP FUNCTION list_unfired_cancellation_refunds(interval, integer);
DROP FUNCTION list_stuck_refunds(interval);
DROP FUNCTION claim_refund_fire(integer, interval);
DROP FUNCTION settle_refund(integer, varchar, boolean);

-- The refund sweep's work list (POST /api/v1/cron/refunds, #496): checkout
-- refunds never sent to CHIP, oldest first, capped by p_limit, leaving out
-- those queued less than p_min_age ago (so the "tournament is off" email goes
-- out first), those with no CHIP purchase, and those with nothing left to send
-- because every line was charged back.
CREATE FUNCTION list_unfired_cancellation_refunds(
  p_min_age interval,
  p_limit   integer
)
RETURNS TABLE (
  checkout_refund_id integer,
  tournament_id      uuid,
  created_at         timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT cr.id, t.id, cr.created_at
  FROM checkout_refunds cr
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
   AND a.status = 'paid'
   AND a.chip_purchase_id IS NOT NULL
  JOIN tournaments t ON t.id = a.tournament_id
  WHERE cr.processed_at IS NULL
    AND cr.chip_refund_id IS NULL
    AND cr.last_fired_at IS NULL
    AND cr.created_at <= now() - p_min_age
    AND EXISTS (
      SELECT 1 FROM refunds rf
      WHERE rf.checkout_refund_id = cr.id
        AND (t.status = 'cancelled' OR rf.reason IN ('tournament_rescheduled', 'duplicate_payment'))
        AND NOT is_payment_charged_back(rf.payment_id)
    )
  ORDER BY cr.created_at, cr.id
  LIMIT p_limit;
$$;

REVOKE EXECUTE ON FUNCTION list_unfired_cancellation_refunds(interval, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_unfired_cancellation_refunds(interval, integer) TO service_role;

-- Locks and stamps a checkout refund right before it is sent to CHIP, so two
-- callers can't both send it, and works out the amount: every line in it,
-- added up. A line charged back since it was queued is moved to a checkout
-- refund of its own, unsent: its money is already with the payer, and the rest
-- must still settle as a whole. If the dispute is reversed, the sweep picks it
-- up from there. already_refunded_cents is what the purchase had given back
-- before this one, so the caller can tell from CHIP's own figures whether it
-- already went through.
CREATE FUNCTION claim_refund_fire(
  p_checkout_refund_id integer,
  p_min_age            interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund       checkout_refunds;
  v_attempt      checkout_attempts;
  v_amount       integer;
  v_charged_back integer[];
  v_parked_id    integer;
  v_refunded     integer;
BEGIN
  SELECT * INTO v_refund FROM checkout_refunds WHERE id = p_checkout_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_refund.processed_at IS NOT NULL OR v_refund.chip_refund_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF NOT refund_fire_due(v_refund.last_fired_at, p_min_age) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'in_flight');
  END IF;

  SELECT SUM(p.gross_amount_cents) FILTER (WHERE NOT x.charged_back),
         array_agg(rf.id) FILTER (WHERE x.charged_back)
  INTO v_amount, v_charged_back
  FROM refunds rf
  JOIN payments p ON p.id = rf.payment_id
  CROSS JOIN LATERAL (SELECT is_payment_charged_back(rf.payment_id) AS charged_back) x
  WHERE rf.checkout_refund_id = v_refund.id;

  IF v_amount IS NULL THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', CASE WHEN v_charged_back IS NULL THEN 'not_found' ELSE 'charged_back' END
    );
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE id = v_refund.checkout_attempt_id;
  IF v_attempt.status IS DISTINCT FROM 'paid' OR v_attempt.chip_purchase_id IS NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_purchase');
  END IF;

  IF v_charged_back IS NOT NULL THEN
    INSERT INTO checkout_refunds (checkout_attempt_id, created_at)
    VALUES (v_refund.checkout_attempt_id, v_refund.created_at)
    RETURNING id INTO v_parked_id;
    UPDATE refunds SET checkout_refund_id = v_parked_id WHERE id = ANY (v_charged_back);
  END IF;

  SELECT COALESCE(-SUM(l.amount_cents), 0)::integer INTO v_refunded
  FROM ledger l
  JOIN payments p ON p.id = l.payment_id
  WHERE l.type = 'refund'
    AND p.checkout_attempt_id = v_attempt.id;

  UPDATE checkout_refunds SET last_fired_at = now() WHERE id = v_refund.id;

  RETURN jsonb_build_object(
    'claimed',                   true,
    'original_chip_purchase_id', v_attempt.chip_purchase_id,
    'refund_amount_cents',       v_amount,
    'purchase_total_cents',      v_attempt.total_gross_cents,
    'already_refunded_cents',    v_refunded
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_refund_fire(integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_refund_fire(integer, interval) TO service_role;

-- Checkout refunds still owed that nothing is moving, for the admin "Stuck
-- refunds" page and dashboard count, oldest first: one row each, with its
-- players and the total. Lists exactly what claim_refund_fire would accept,
-- plus those with no CHIP purchase, which need a hand. A never-sent one only
-- counts as stuck once the sweep has had p_min_age to reach it. Lines charged
-- back are left out.
CREATE FUNCTION list_stuck_refunds(p_min_age interval)
RETURNS TABLE (
  checkout_refund_id        integer,
  tournament_id             uuid,
  tournament_name           varchar(255),
  payer_name                text,
  payer_email               varchar(255),
  player_names              text[],
  amount_cents              integer,
  created_at                timestamptz,
  last_fired_at             timestamptz,
  failed_at                 timestamptz,
  original_chip_purchase_id varchar(255)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT cr.id, t.id, t.name,
         NULLIF(btrim(concat_ws(' ', pl.first_name, pl.last_name)), ''),
         u.email,
         owed.player_names, owed.amount_cents, cr.created_at, cr.last_fired_at, cr.failed_at,
         CASE WHEN a.status = 'paid' THEN a.chip_purchase_id END
  FROM checkout_refunds cr
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
  JOIN tournaments t       ON t.id = a.tournament_id
  CROSS JOIN LATERAL (
    SELECT array_agg(COALESCE(NULLIF(btrim(concat_ws(' ', rp.first_name, rp.last_name)), ''), 'Unknown player')
                     ORDER BY p.id) AS player_names,
           SUM(p.gross_amount_cents)::integer AS amount_cents
    FROM refunds rf
    JOIN payments p       ON p.id = rf.payment_id
    JOIN registrations r  ON r.id = rf.registration_id
    LEFT JOIN players rp  ON rp.id = r.player_id
    WHERE rf.checkout_refund_id = cr.id
      AND NOT is_payment_charged_back(rf.payment_id)
  ) owed
  LEFT JOIN users u        ON u.id = a.payer_user_id
  LEFT JOIN players pl     ON pl.user_id = a.payer_user_id
  WHERE cr.processed_at IS NULL
    AND cr.chip_refund_id IS NULL
    AND refund_fire_due(cr.last_fired_at, p_min_age)
    AND (cr.last_fired_at IS NOT NULL OR cr.created_at <= now() - p_min_age)
    AND owed.amount_cents IS NOT NULL
  ORDER BY cr.created_at, cr.id;
$$;

REVOKE EXECUTE ON FUNCTION list_stuck_refunds(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_stuck_refunds(interval) TO service_role;

-- Settles a checkout refund from CHIP's answer. Paid: one 'refund' entry on
-- the ledger per player, for the line's gross, in the same transaction that
-- stamps processed_at. Failed: failed_at keeps the first failure, and the
-- refund stays owed. Idempotent: CHIP's answer and its webhook can both
-- arrive. newly_settled / newly_failed gate the email to one per outcome.
CREATE FUNCTION settle_refund(
  p_checkout_refund_id integer,
  p_chip_refund_id     varchar(255),
  p_paid               boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund checkout_refunds;
  v_now    timestamptz := now();
BEGIN
  SELECT * INTO v_refund FROM checkout_refunds WHERE id = p_checkout_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'checkout refund % not found', p_checkout_refund_id USING ERRCODE = 'P0002';
  END IF;

  IF v_refund.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'checkout_refund_id', v_refund.id,
      'already_processed',  true,
      'settled',            true,
      'newly_settled',      false,
      'newly_failed',       false
    );
  END IF;

  IF p_paid THEN
    INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, payment_id, refund_id, created_at)
    SELECT 'refund', -p.gross_amount_cents, c.currency, p.tournament_id, t.organization_id, p.id, rf.id, v_now
    FROM refunds rf
    JOIN payments p          ON p.id = rf.payment_id
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    JOIN tournaments t       ON t.id = p.tournament_id
    WHERE rf.checkout_refund_id = v_refund.id
    ORDER BY rf.id;

    UPDATE checkout_refunds
    SET chip_refund_id = p_chip_refund_id,
        processed_at   = v_now
    WHERE id = v_refund.id;
  ELSE
    UPDATE checkout_refunds
    SET chip_refund_id = COALESCE(p_chip_refund_id, chip_refund_id),
        failed_at      = COALESCE(failed_at, v_now)
    WHERE id = v_refund.id;
  END IF;

  RETURN jsonb_build_object(
    'checkout_refund_id', v_refund.id,
    'already_processed',  false,
    'settled',            p_paid,
    'newly_settled',      p_paid,
    'newly_failed',       NOT p_paid AND v_refund.failed_at IS NULL
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION settle_refund(integer, varchar, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_refund(integer, varchar, boolean) TO service_role;

-- As in 473: a refund made in the CHIP dashboard. Its lines go under one
-- checkout refund of their own, never one still waiting to be sent.

CREATE OR REPLACE FUNCTION record_out_of_band_refund(
  p_chip_purchase_id varchar(255),
  p_chip_refund_id   varchar(255),
  p_amount_cents     integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt    checkout_attempts;
  v_targets    bigint[];
  v_all        bigint[];
  v_one        bigint;
  v_remaining  bigint;
  v_refund_id  integer;
  v_parent_id  integer;
  v_refund_ids integer[] := '{}';
  v_regs       uuid[] := '{}';
  v_line       payments;
BEGIN
  IF p_chip_refund_id IS NULL OR btrim(p_chip_refund_id) = '' THEN
    RAISE EXCEPTION 'a CHIP refund id is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE chip_purchase_id = p_chip_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  PERFORM 1 FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  IF EXISTS (SELECT 1 FROM checkout_refunds WHERE chip_refund_id = p_chip_refund_id) THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded', 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  IF v_attempt.status = 'paid' THEN
    WITH lines AS (
      SELECT p.id, p.gross_amount_cents
      FROM payments p
      WHERE p.checkout_attempt_id = v_attempt.id
        AND p.gross_amount_cents > 0
        AND NOT EXISTS (SELECT 1 FROM refunds rf WHERE rf.payment_id = p.id)
    )
    SELECT COALESCE(SUM(l.gross_amount_cents), 0),
           array_agg(l.id ORDER BY l.id),
           (array_agg(l.id ORDER BY l.id) FILTER (WHERE l.gross_amount_cents = p_amount_cents))[1]
    INTO v_remaining, v_all, v_one
    FROM lines l;
  END IF;

  IF p_amount_cents IS NOT NULL AND v_remaining > 0 AND p_amount_cents = v_remaining THEN
    v_targets := v_all;
  ELSIF v_one IS NOT NULL THEN
    v_targets := ARRAY[v_one];
  END IF;

  IF v_targets IS NULL THEN
    RETURN jsonb_build_object(
      'recorded',         false,
      'reason',           'unmatched',
      'tournament_id',    v_attempt.tournament_id,
      'refundable_cents', COALESCE(v_remaining, 0)
    );
  END IF;

  INSERT INTO checkout_refunds (checkout_attempt_id) VALUES (v_attempt.id) RETURNING id INTO v_parent_id;

  FOR v_line IN SELECT * FROM payments WHERE id = ANY (v_targets) ORDER BY id LOOP
    INSERT INTO refunds (registration_id, payment_id, reason, checkout_refund_id)
    VALUES (v_line.registration_id, v_line.id, 'chip_dashboard', v_parent_id)
    RETURNING id INTO v_refund_id;

    v_refund_ids := v_refund_ids || v_refund_id;
    v_regs := v_regs || v_line.registration_id;
  END LOOP;

  PERFORM settle_refund(v_parent_id, p_chip_refund_id, true);

  RETURN jsonb_build_object(
    'recorded',         true,
    'tournament_id',    v_attempt.tournament_id,
    'refund_ids',       to_jsonb(v_refund_ids),
    'registration_ids', to_jsonb(v_regs),
    'amount_cents',     p_amount_cents
  );
END;
$$;

-- ---- readers of the columns that moved --------------------------------------
-- Unchanged but for reading them from checkout_refunds.

CREATE OR REPLACE FUNCTION review_tournament_cancellation(
  p_request_id  integer,
  p_reviewer_id uuid,
  p_action      text,
  p_review_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request     tournament_cancellation_requests;
  v_new_status  approval_status;
  v_reviewed_at timestamptz := now();
  v_note        text := NULLIF(btrim(p_review_note), '');
  v_paid_out    bigint;
  v_refunds_due bigint;
  v_held        bigint;
  v_started     boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'a review note is required to reject' USING ERRCODE = '22023';
  END IF;
  PERFORM assert_global_permission(p_reviewer_id, 'platform.tournament_cancellation.review');

  SELECT * INTO v_request
  FROM tournament_cancellation_requests
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cancellation request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;
  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'cancellation request % already reviewed', p_request_id USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'approve' THEN
    SELECT (start_date::timestamp AT TIME ZONE timezone) <= v_reviewed_at INTO v_started
    FROM tournaments
    WHERE id = v_request.tournament_id
    FOR UPDATE;
    IF v_started THEN
      RAISE EXCEPTION 'CANCELLATION_NOT_ALLOWED: tournament_started' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM payouts po
      WHERE po.tournament_id = v_request.tournament_id AND po.status = 'processing'
    ) THEN
      RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: a payout is being sent'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(-SUM(l.amount_cents), 0) INTO v_paid_out
    FROM ledger l
    WHERE l.tournament_id = v_request.tournament_id
      AND l.type = 'payout';

    IF v_paid_out > 0 THEN
      SELECT COALESCE(SUM(p.gross_amount_cents), 0) INTO v_refunds_due
      FROM registrations r
      JOIN payments p          ON p.id = r.current_payment_id
      JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
      WHERE r.tournament_id = v_request.tournament_id
        AND r.status = 'confirmed'
        AND c.status = 'paid'
        AND NOT is_payment_charged_back(p.id)
        AND NOT EXISTS (SELECT 1 FROM refunds f WHERE f.payment_id = p.id);

      -- A refund already waiting is still owed from the same money. One can
      -- wait after a payout when a dispute closed as lost is reversed.
      SELECT v_refunds_due + COALESCE(SUM(p.gross_amount_cents), 0) INTO v_refunds_due
      FROM refunds f
      JOIN checkout_refunds cr ON cr.id = f.checkout_refund_id
      JOIN payments p ON p.id = f.payment_id
      WHERE p.tournament_id = v_request.tournament_id
        AND cr.processed_at IS NULL
        AND NOT is_payment_charged_back(p.id);

      SELECT COALESCE(SUM(l.amount_cents), 0) INTO v_held
      FROM ledger l
      WHERE l.tournament_id = v_request.tournament_id
        AND l.type <> 'gateway_fee';

      IF v_refunds_due > v_held THEN
        RAISE EXCEPTION 'CANCELLATION_BLOCKED_BY_PAYOUT: % cents paid out, % cents short of the refunds',
          v_paid_out, v_refunds_due - v_held
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  v_new_status := CASE p_action WHEN 'approve' THEN 'approved' ELSE 'rejected' END;

  UPDATE tournament_cancellation_requests
  SET status      = v_new_status,
      reviewed_by = p_reviewer_id,
      reviewed_at = v_reviewed_at,
      review_note = v_note
  WHERE id = p_request_id;

  IF p_action = 'approve' THEN
    UPDATE tournaments
    SET status = 'cancelled'
    WHERE id = v_request.tournament_id;

    INSERT INTO refunds (registration_id, payment_id, reason, created_at)
    SELECT r.id, p.id, 'tournament_cancelled', v_reviewed_at
    FROM registrations r
    JOIN payments p          ON p.id = r.current_payment_id
    JOIN checkout_attempts c ON c.id = p.checkout_attempt_id
    WHERE r.tournament_id = v_request.tournament_id
      AND r.status = 'confirmed'
      AND c.status = 'paid'
      AND p.gross_amount_cents > 0
      AND NOT is_payment_charged_back(p.id)
    ON CONFLICT (payment_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'id', v_request.id,
    'tournament_id', v_request.tournament_id,
    'status', v_new_status,
    'reviewed_at', v_reviewed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION tournament_payout_block_reason(p_tournament_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM tournaments t WHERE t.id = p_tournament_id)
      THEN 'tournament_not_found'
    WHEN EXISTS (SELECT 1 FROM tournaments t WHERE t.id = p_tournament_id AND t.status = 'cancelled')
      THEN 'tournament_cancelled'
    WHEN EXISTS (
      SELECT 1 FROM tournament_cancellation_requests c
      WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
    )
      THEN 'cancellation_pending'
    WHEN EXISTS (
      SELECT 1 FROM tournament_reschedule_requests q
      WHERE q.tournament_id = p_tournament_id
        AND (q.status = 'pending' OR (q.status = 'approved' AND q.choice_deadline > now()))
    )
      THEN 'reschedule_pending'
    WHEN EXISTS (
      SELECT 1 FROM refunds rf
      JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
      JOIN registrations r ON r.id = rf.registration_id
      WHERE r.tournament_id = p_tournament_id
        AND cr.processed_at IS NULL
        AND NOT is_payment_charged_back(rf.payment_id)
    )
      THEN 'refund_pending'
    WHEN EXISTS (
      SELECT 1 FROM chargebacks cb
      WHERE cb.tournament_id = p_tournament_id
        AND cb.status = 'open'
        AND cb.checkout_attempt_id IS NOT NULL
    )
      THEN 'chargeback_open'
  END;
$$;

CREATE OR REPLACE FUNCTION early_payout_cap(
  p_tournament_id      uuid,
  p_exclude_request_id integer DEFAULT NULL
)
RETURNS TABLE (
  net_revenue_cents     bigint,
  paid_payouts_cents    bigint,
  live_refund_cents     bigint,
  max_pct               integer,
  ceiling_cents         bigint,
  early_committed_cents bigint,
  available_cents       integer,
  cap_cents             integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  -- Mirrors EARLY_PAYOUT_MAX_PCT in src/services/payouts/constants.ts.
  c_max_pct CONSTANT integer := 50;
BEGIN
  RETURN QUERY
  WITH figures AS (
    SELECT
      COALESCE((
        SELECT SUM(s.net_revenue_cents) FROM tournament_payout_summary s
        WHERE s.tournament_id = p_tournament_id
      ), 0)::bigint AS net_revenue,
      COALESCE((
        SELECT SUM(s.total_payouts_cents) FROM tournament_payout_summary s
        WHERE s.tournament_id = p_tournament_id
      ), 0)::bigint AS paid_payouts,
      COALESCE((
        SELECT SUM(p.gross_amount_cents)
        FROM refunds rf
        JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
        JOIN payments p ON p.id = rf.payment_id
        WHERE p.tournament_id = p_tournament_id
          AND cr.processed_at IS NULL
          AND NOT is_payment_charged_back(p.id)
      ), 0)::bigint AS live_refunds,
      COALESCE((
        SELECT SUM(COALESCE((
                 SELECT -SUM(l.amount_cents)
                 FROM payouts po
                 JOIN ledger l ON l.payout_id = po.id AND l.type = 'payout'
                 WHERE po.early_payout_request_id = r.id AND po.status = 'paid'
               ), r.amount_cents))
        FROM early_payout_requests r
        WHERE r.tournament_id = p_tournament_id
          AND r.status IN ('pending', 'approved')
          AND r.id IS DISTINCT FROM p_exclude_request_id
      ), 0)::bigint AS committed,
      available_payout_cents(p_tournament_id, NULL, p_exclude_request_id) AS available
  )
  SELECT
    f.net_revenue,
    f.paid_payouts,
    f.live_refunds,
    c_max_pct,
    GREATEST(0, FLOOR(f.net_revenue * c_max_pct / 100.0))::bigint,
    f.committed,
    f.available,
    GREATEST(0, LEAST(f.available::bigint, FLOOR(f.net_revenue * c_max_pct / 100.0)::bigint - f.committed))::integer
  FROM figures f;
END;
$$;

CREATE OR REPLACE FUNCTION account_deletion_blocker(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM guardianships
      WHERE guardian_user_id = p_user_id AND status = 'active'
    ) THEN 'GUARDIAN_HAS_DEPENDENTS'
    WHEN EXISTS (
      SELECT 1
      FROM organization_staff s
      JOIN roles r ON r.id = s.role_id
      JOIN organizations o ON o.id = s.organization_id
      WHERE s.user_id = p_user_id
        AND r.name = 'owner'
        AND (o.deleted_at IS NULL OR EXISTS (
          SELECT 1 FROM organization_staff other
          WHERE other.organization_id = o.id AND other.user_id <> p_user_id))
    ) THEN 'ACCOUNT_OWNS_ORGANIZATION'
    WHEN EXISTS (
      SELECT 1 FROM user_global_roles WHERE user_id = p_user_id
    ) THEN 'ACCOUNT_HAS_GLOBAL_ROLE'
    WHEN EXISTS (
      SELECT 1
      FROM registrations r
      JOIN payments p ON p.id = r.current_payment_id
      JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
      LEFT JOIN players pl ON pl.id = r.player_id
      WHERE r.status = 'pending_payment'
        AND a.due_at > now()
        AND p_user_id IN (a.payer_user_id, pl.user_id)
    ) THEN 'ACCOUNT_HAS_PENDING_PAYMENT'
    WHEN EXISTS (
      SELECT 1
      FROM refunds f
      JOIN checkout_refunds cr ON cr.id = f.checkout_refund_id
      JOIN payments p ON p.id = f.payment_id
      JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
      JOIN registrations r ON r.id = f.registration_id
      LEFT JOIN players pl ON pl.id = r.player_id
      WHERE cr.processed_at IS NULL
        AND p_user_id IN (a.payer_user_id, pl.user_id)
    ) THEN 'ACCOUNT_HAS_PENDING_REFUND'
    WHEN EXISTS (
      SELECT 1
      FROM registrations r
      JOIN players pl ON pl.id = r.player_id
      JOIN tournaments t ON t.id = r.tournament_id
      WHERE pl.user_id = p_user_id
        AND r.status = 'confirmed'
        AND t.status = 'published'
        AND t.end_date >= (now() AT TIME ZONE t.timezone)::date
    ) THEN 'ACCOUNT_HAS_UPCOMING_ENTRY'
  END;
$$;

CREATE OR REPLACE FUNCTION record_chargeback(
  p_chip_payment_id  varchar(255),
  p_chip_purchase_id varchar(255),
  p_amount_cents     integer,
  p_payment_method   varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_attempt    checkout_attempts;
  v_org_id     uuid;
  v_existing   integer;
  v_cb_id      integer;
  v_remaining  bigint;
  v_all        bigint[];
  v_one        bigint;
  v_targets    bigint[];
  v_booked     integer := 0;
  v_loss       integer := 0;
  v_regs       uuid[] := '{}';
  v_shortfall  integer := 0;
BEGIN
  IF p_chip_payment_id IS NULL OR btrim(p_chip_payment_id) = '' THEN
    RAISE EXCEPTION 'a CHIP payment id is required' USING ERRCODE = '22023';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'a positive chargeback amount is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt FROM checkout_attempts WHERE chip_purchase_id = p_chip_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'unknown_purchase');
  END IF;

  SELECT organization_id INTO v_org_id FROM tournaments WHERE id = v_attempt.tournament_id FOR UPDATE;

  SELECT id INTO v_existing FROM chargebacks WHERE chip_payment_id = p_chip_payment_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'recorded', false, 'reason', 'already_recorded',
      'chargeback_id', v_existing, 'tournament_id', v_attempt.tournament_id
    );
  END IF;

  INSERT INTO chargebacks (
    chip_payment_id, chip_purchase_id, tournament_id, checkout_attempt_id, amount_cents, payment_method
  ) VALUES (
    p_chip_payment_id, p_chip_purchase_id, v_attempt.tournament_id, v_attempt.id, p_amount_cents, p_payment_method
  ) RETURNING id INTO v_cb_id;

  IF v_attempt.status = 'paid' THEN
    WITH lines AS (
      SELECT p.id, p.gross_amount_cents
      FROM payments p
      WHERE p.checkout_attempt_id = v_attempt.id
        AND p.gross_amount_cents > 0
        AND NOT EXISTS (
          SELECT 1 FROM refunds rf
          JOIN checkout_refunds cr ON cr.id = rf.checkout_refund_id
          WHERE rf.payment_id = p.id
            AND (cr.processed_at IS NOT NULL
                 OR cr.chip_refund_id IS NOT NULL
                 OR (cr.last_fired_at IS NOT NULL
                     AND (cr.failed_at IS NULL OR cr.failed_at < cr.last_fired_at)))
        )
        AND NOT EXISTS (
          SELECT 1 FROM ledger c
          WHERE c.type = 'chargeback'
            AND c.payment_id = p.id
            AND NOT EXISTS (
              SELECT 1 FROM ledger rv
              WHERE rv.type = 'chargeback_reversal'
                AND rv.chargeback_id = c.chargeback_id
                AND rv.payment_id = c.payment_id
            )
        )
    )
    SELECT COALESCE(SUM(l.gross_amount_cents), 0),
           array_agg(l.id ORDER BY l.id),
           (array_agg(l.id ORDER BY l.id) FILTER (WHERE l.gross_amount_cents = p_amount_cents))[1]
    INTO v_remaining, v_all, v_one
    FROM lines l;

    IF v_remaining > 0 AND p_amount_cents = v_remaining THEN
      v_targets := v_all;
    ELSIF v_one IS NOT NULL THEN
      v_targets := ARRAY[v_one];
    END IF;

    IF v_targets IS NOT NULL THEN
      INSERT INTO ledger (type, amount_cents, currency, tournament_id, organization_id, payment_id, chargeback_id)
      SELECT 'chargeback', -p.gross_amount_cents, v_attempt.currency,
             v_attempt.tournament_id, v_org_id, p.id, v_cb_id
      FROM payments p
      WHERE p.id = ANY (v_targets)
      ORDER BY p.id;

      SELECT COALESCE(SUM(p.gross_amount_cents), 0), COALESCE(SUM(p.net_amount_cents), 0),
             array_agg(p.registration_id ORDER BY p.id)
      INTO v_booked, v_loss, v_regs
      FROM payments p
      WHERE p.id = ANY (v_targets);
    END IF;
  END IF;

  SELECT GREATEST(0, -COALESCE(SUM(s.net_payout_cents), 0))::integer INTO v_shortfall
  FROM tournament_payout_summary s
  WHERE s.tournament_id = v_attempt.tournament_id;

  RETURN jsonb_build_object(
    'recorded',             true,
    'chargeback_id',        v_cb_id,
    'tournament_id',        v_attempt.tournament_id,
    'booked_cents',         v_booked,
    'organizer_loss_cents', v_loss,
    'registration_ids',     to_jsonb(COALESCE(v_regs, '{}')),
    'shortfall_cents',      COALESCE(v_shortfall, 0)
  );
END;
$$;

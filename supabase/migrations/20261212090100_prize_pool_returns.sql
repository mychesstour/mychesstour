-- =============================================================================
-- Returning prize pool money to its funders (#610).
--
-- Organizer Agreement clause 9 promises that prize pool money that isn't
-- awarded goes back to the funders, pro rata to what each paid in, less
-- transfer costs: a prize with no eligible winner, a forfeit, anything paid in
-- beyond the declared prizes, and the whole pool when the tournament is
-- cancelled. Until now an admin worked it out and refunded each funder by hand.
--
--   prize_returns  one row per funder purchase per return: the share of a
--     return to refund against one paid prize_fundings row. Queued in the
--     database, refunded by the app (CHIP Collect partial refund of that
--     purchase), settled here. The same four phases as a cancellation refund
--     (docs/wiki/refund-flow.md): queue, fire, settle, webhook.
--
--   prize_winner_entry_deadline(tournament)  three calendar months after
--     tournament_end_instant, in the venue's timezone, as prize_claim_deadline
--     counts its twelve. Winners can be entered until then; after it a
--     declared prize with no winner entered is released to the funders
--     instead of waiting out the claim deadline. A winner already entered
--     keeps the full twelve months to claim.
--   enter_prize_award  refuses with PRIZE_AWARD_NOT_ALLOWED:
--     winner_entry_closed from the entry deadline on. Reviewing an award
--     entered before it is unaffected.
--
--   prize_pool_returnable(tournament)  how much may go back now, and why:
--     * cancelled: everything not already being sent to a winner (an approved
--       award 'processing'). An approved award still 'pending' is never sent:
--       claim_prize_award_send refuses a cancelled tournament.
--     * published, past prize_claim_deadline: the same. Awards still 'pending'
--       are forfeited by the daily run; they can't be claimed.
--     * published, past prize_winner_entry_deadline: everything but the
--       awards entered and not yet paid or refused (approved 'pending' or
--       'processing', or waiting for review). A declared prize nobody was
--       entered for goes back.
--     * published, after the last day of play: what the declared prizes no
--       longer need. Winners can still be entered until the entry deadline,
--       so every declared prize not yet paid stays held, as does any award
--       entered or approved beyond them. Before the deadline that leaves
--       only money paid in beyond the declared prizes.
--     * a tournament the platform doesn't distribute for (the organizer took
--       distribution back before anything was paid, and a cancelled link was
--       paid anyway): everything not being sent.
--     * otherwise (draft, pending_funding, before the last day of play, a
--       cancellation under review): nothing.
--     Already returned money and returns still in flight are taken off first.
--
--   queue_prize_pool_return(tournament)  under the tournament lock, splits
--     what is returnable across the paid prize_fundings rows, pro rata to
--     what each paid in, never more than a purchase has left to refund, with
--     the rounding remainder going to the earliest payments, so the shares
--     always add up to the total. Safe to call any time and as often as
--     wanted: an in-flight return is already taken off, so a second call
--     queues nothing. Called by the cancellation approval and the daily run.
--     Transfer costs: a CHIP Collect refund costs the merchant nothing that
--     is passed on, so nothing is deducted. A return CHIP refuses is left for
--     an admin, who can record a return made outside the app.
--
--   list_prize_pool_return_candidates()  the daily run's work list.
--   list_unfired_prize_returns, claim_prize_return_fire, settle_prize_return
--     the twins of list_unfired_cancellation_refunds, claim_refund_fire and
--     settle_refund. The fire-due rule is refund_fire_due's.
--   record_manual_prize_return(return, admin, reference)  books a return an
--     admin made outside the app (a CHIP Send transfer, a bank transfer) for
--     a purchase CHIP will no longer refund. Refused while a fire is in
--     flight, so a webhook can't settle the same return a second time.
--   list_prize_returns(p_min_age)  the admin page: every return not settled,
--     and those settled in the last 30 days, with whether each may be retried
--     or recorded now (fire_due).
--
--   tournament_payout_summary  gains total_prize_returned_cents, taken off
--     prize_pool_balance_cents. net_payout_cents is unchanged.
--   prize_pool_position  gains returned_cents and returning_cents, and its
--     balance and available figures leave out returned and in-flight money.
--   available_prize_pool_cents  leaves them out too, so an award can't be
--     approved against money on its way back to a funder.
-- =============================================================================

CREATE TYPE prize_return_reason AS ENUM ('tournament_cancelled', 'not_awarded');

CREATE TABLE prize_returns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id    uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  prize_funding_id uuid NOT NULL REFERENCES prize_fundings(id) ON DELETE RESTRICT,
  amount_cents     integer NOT NULL,
  reason           prize_return_reason NOT NULL,
  queued_at        timestamptz NOT NULL DEFAULT now(),
  last_fired_at    timestamptz,
  failed_at        timestamptz,
  chip_refund_id   varchar(255),
  payment_id       uuid REFERENCES payments(id) ON DELETE RESTRICT,
  processed_at     timestamptz,
  recorded_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  manual_reference text,

  CONSTRAINT chk_prize_return_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT chk_prize_return_settled_shape CHECK ((processed_at IS NULL) = (payment_id IS NULL)),
  CONSTRAINT chk_prize_return_manual_shape CHECK (
    manual_reference IS NULL OR (processed_at IS NOT NULL AND btrim(manual_reference) <> '')
  )
);

COMMENT ON TABLE prize_returns IS
  'Prize pool money going back to a funder (#610): one row per paid prize_fundings purchase per return, refunded through CHIP Collect and booked as a type=prize_return payment.';
COMMENT ON COLUMN prize_returns.last_fired_at IS
  'When the app last asked CHIP to refund this share (claim_prize_return_fire). Tells a return awaiting its webhook apart from a stuck one, as refunds.last_fired_at does.';
COMMENT ON COLUMN prize_returns.manual_reference IS
  'Set when an admin recorded a return made outside the app (record_manual_prize_return): the transfer reference.';

CREATE INDEX idx_prize_returns_tournament ON prize_returns (tournament_id);
CREATE INDEX idx_prize_returns_funding ON prize_returns (prize_funding_id);
CREATE INDEX idx_prize_returns_open ON prize_returns (queued_at) WHERE processed_at IS NULL;
CREATE UNIQUE INDEX uniq_prize_return_chip_refund ON prize_returns (chip_refund_id)
  WHERE chip_refund_id IS NOT NULL;

ALTER TABLE prize_returns ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org payout viewers can view prize returns"
ON prize_returns FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = prize_returns.tournament_id
      AND has_org_permission(app_user_id(), t.organization_id, 'payout.view')
  )
);

CREATE POLICY "Platform admins full access to prize returns"
ON prize_returns FOR ALL
USING (has_global_permission(app_user_id(), 'platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON prize_returns FROM anon, authenticated;

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON prize_returns
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

DROP INDEX idx_payments_payout_summary;
CREATE INDEX idx_payments_payout_summary ON payments (tournament_id, organization_id, type)
  INCLUDE (gross_amount_cents)
  WHERE status = 'paid'
  AND type IN ('registration', 'player_prize', 'prize_funding', 'prize_return', 'refund', 'organizer_payout');

-- tournament_payout_summary: as in 001_tables.sql, plus total_prize_returned_cents
-- (a new column must go last) taken off prize_pool_balance_cents.
CREATE OR REPLACE VIEW tournament_payout_summary
WITH (security_invoker = true) AS
WITH payment_totals AS (
  SELECT
    tournament_id,
    organization_id,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_registration_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS registration_fee_cents,
    SUM(CASE WHEN type = 'registration' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_registration_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_refunded_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN platform_fee_cents ELSE 0 END
    ) AS refunded_fee_cents,
    SUM(CASE WHEN type = 'refund' AND status = 'paid'
        THEN net_amount_cents ELSE 0 END
    ) AS net_refunded_cents,
    SUM(CASE WHEN type = 'prize_funding' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_funding_cents,
    SUM(CASE WHEN type = 'player_prize' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prizes_cents,
    SUM(CASE WHEN type = 'organizer_payout' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_payouts_cents,
    SUM(CASE WHEN type = 'prize_return' AND status = 'paid'
        THEN gross_amount_cents ELSE 0 END
    ) AS total_prize_returned_cents
  FROM payments
  GROUP BY tournament_id, organization_id
)
SELECT
  tournament_id,
  organization_id,
  total_registration_cents,
  total_refunded_cents,
  total_prize_funding_cents,
  total_prizes_cents,
  total_payouts_cents,
  total_registration_cents - total_refunded_cents AS net_collected_cents,
  registration_fee_cents - refunded_fee_cents AS effective_platform_fee_cents,
  net_registration_cents - net_refunded_cents AS net_revenue_cents,
  (net_registration_cents - net_refunded_cents)
    - total_payouts_cents AS net_payout_cents,
  total_prize_funding_cents - total_prizes_cents - total_prize_returned_cents
    AS prize_pool_balance_cents,
  total_prize_returned_cents
FROM payment_totals;

-- What returns are still in flight for a tournament: queued or fired, not
-- settled. Already counted against the pool, so nothing queues them twice.
CREATE OR REPLACE FUNCTION prize_returns_in_flight_cents(p_tournament_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(SUM(r.amount_cents), 0)::integer
  FROM prize_returns r
  WHERE r.tournament_id = p_tournament_id
    AND r.processed_at IS NULL;
$$;

-- prize_pool_position gains returned_cents and returning_cents (a new OUT
-- column changes the return type, so it is dropped and created). balance
-- leaves out returned money and available leaves out in-flight returns too.
-- Otherwise as in 20261211090000_prize_claim_deadline.sql.
DROP FUNCTION prize_pool_position(uuid);

CREATE FUNCTION prize_pool_position(p_tournament_id uuid)
RETURNS TABLE (
  distribution         text,
  declared_cents       integer,
  funded_cents         integer,
  paid_out_cents       integer,
  balance_cents        integer,
  reserved_cents       integer,
  pending_review_cents integer,
  available_cents      integer,
  fully_funded         boolean,
  forfeited_cents      integer,
  returned_cents       integer,
  returning_cents      integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH t AS (
    SELECT COALESCE(tt.prizes->>'distribution', 'organizer') AS distribution,
           declared_prize_total_cents(tt.prizes) AS declared
    FROM tournaments tt
    WHERE tt.id = p_tournament_id
  ),
  ledger AS (
    SELECT COALESCE(SUM(s.total_prize_funding_cents), 0)::integer  AS funded,
           COALESCE(SUM(s.total_prizes_cents), 0)::integer         AS paid_out,
           COALESCE(SUM(s.total_prize_returned_cents), 0)::integer AS returned
    FROM tournament_payout_summary s
    WHERE s.tournament_id = p_tournament_id
  ),
  awards AS (
    SELECT
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.approval = 'approved' AND a.status IN ('pending', 'processing')
      ), 0)::integer AS reserved,
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.approval = 'pending'
      ), 0)::integer AS pending_review,
      COALESCE(SUM(a.amount_cents) FILTER (
        WHERE a.forfeited_at IS NOT NULL
      ), 0)::integer AS forfeited
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id
  ),
  in_flight_returns AS (
    SELECT prize_returns_in_flight_cents(p_tournament_id) AS in_flight
  )
  SELECT
    t.distribution,
    t.declared,
    l.funded,
    l.paid_out,
    l.funded - l.paid_out - l.returned,
    a.reserved,
    a.pending_review,
    GREATEST(0, l.funded - l.paid_out - l.returned - r.in_flight - a.reserved),
    t.distribution <> 'platform' OR l.funded >= t.declared,
    a.forfeited,
    l.returned,
    r.in_flight
  FROM t, ledger l, awards a, in_flight_returns r;
$$;

-- available_prize_pool_cents: as in 006_payment_functions.sql, less money
-- returned or on its way back to a funder.
CREATE OR REPLACE FUNCTION available_prize_pool_cents(
  p_tournament_id    uuid,
  p_exclude_award_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT GREATEST(
    0,
    COALESCE((
      SELECT SUM(s.prize_pool_balance_cents)
      FROM tournament_payout_summary s
      WHERE s.tournament_id = p_tournament_id
    ), 0)
    - prize_returns_in_flight_cents(p_tournament_id)
    - COALESCE((
      SELECT SUM(a.amount_cents)
      FROM prize_awards a
      WHERE a.tournament_id = p_tournament_id
        AND a.approval = 'approved'
        AND a.status IN ('pending', 'processing')
        AND a.id IS DISTINCT FROM p_exclude_award_id
    ), 0)
  )::integer;
$$;

CREATE OR REPLACE FUNCTION prize_winner_entry_deadline(p_tournament_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT ((tournament_end_instant(t.id) AT TIME ZONE t.timezone) + interval '3 months')
         AT TIME ZONE t.timezone
  FROM tournaments t
  WHERE t.id = p_tournament_id;
$$;

-- enter_prize_award: as in 20261211090000_prize_claim_deadline.sql apart from
-- the winner_entry_closed check.
CREATE OR REPLACE FUNCTION enter_prize_award(
  p_tournament_id uuid,
  p_user_id       uuid,
  p_category      text,
  p_place         text,
  p_amount_cents  integer,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_category   text := btrim(p_category);
  v_place      text := NULLIF(btrim(p_place), '');
  v_declared   integer;
  v_committed  integer;
  v_id         uuid;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'amount_cents must be positive' USING ERRCODE = '22023';
  END IF;
  IF v_category IS NULL OR v_category = '' THEN
    RAISE EXCEPTION 'category is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_tournament.prizes->>'distribution', 'organizer') <> 'platform' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: not_platform_distributed' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;
  -- The final round is played on end_date, so results exist from that day on.
  IF (v_tournament.end_date::timestamp AT TIME ZONE v_tournament.timezone) > now() THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF now() >= prize_claim_deadline(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: claim_deadline_passed' USING ERRCODE = 'P0001';
  END IF;
  IF now() >= prize_winner_entry_deadline(p_tournament_id) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_entry_closed' USING ERRCODE = 'P0001';
  END IF;
  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.user_id = p_user_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;

  v_declared := declared_prize_amount_cents(v_tournament.prizes, v_category, v_place);
  IF v_declared IS NULL OR v_declared <= 0 THEN
    RAISE EXCEPTION 'PRIZE_AWARD_NOT_ALLOWED: prize_not_declared' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.amount_cents), 0) INTO v_committed
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id
      AND a.category = v_category
      AND a.place IS NOT DISTINCT FROM v_place
      AND a.approval <> 'rejected'
      AND a.status <> 'failed';

  IF v_committed + p_amount_cents > v_declared THEN
    RAISE EXCEPTION 'PRIZE_AWARD_EXCEEDS_PRIZE: % cents requested, % cents of this prize is left',
      p_amount_cents, v_declared - v_committed
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO prize_awards (
    tournament_id, organization_id, user_id, category, place, amount_cents, entered_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, p_user_id, v_category, v_place,
    p_amount_cents, p_entered_by
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION prize_pool_returnable(p_tournament_id uuid)
RETURNS TABLE (
  reason           prize_return_reason,
  returnable_cents integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t          tournaments;
  v_platform   boolean;
  v_funded     integer;
  v_paid_out   integer;
  v_returned   integer;
  v_in_flight  integer;
  v_sending    integer;
  v_reserved   integer;
  v_reviewing  integer;
  v_declared   integer;
  v_hold       integer;
BEGIN
  SELECT * INTO v_t FROM tournaments t WHERE t.id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_platform := COALESCE(v_t.prizes->>'distribution', 'organizer') = 'platform';
  v_declared := declared_prize_total_cents(v_t.prizes);

  SELECT COALESCE(SUM(s.total_prize_funding_cents), 0)::integer,
         COALESCE(SUM(s.total_prizes_cents), 0)::integer,
         COALESCE(SUM(s.total_prize_returned_cents), 0)::integer
    INTO v_funded, v_paid_out, v_returned
    FROM tournament_payout_summary s
    WHERE s.tournament_id = p_tournament_id;

  v_in_flight := prize_returns_in_flight_cents(p_tournament_id);

  SELECT
    COALESCE(SUM(a.amount_cents) FILTER (
      WHERE a.approval = 'approved' AND a.status = 'processing'
    ), 0)::integer,
    COALESCE(SUM(a.amount_cents) FILTER (
      WHERE a.approval = 'approved' AND a.status IN ('pending', 'processing')
    ), 0)::integer,
    COALESCE(SUM(a.amount_cents) FILTER (WHERE a.approval = 'pending'), 0)::integer
    INTO v_sending, v_reserved, v_reviewing
    FROM prize_awards a
    WHERE a.tournament_id = p_tournament_id;

  IF v_t.status = 'cancelled' THEN
    v_hold := v_sending;
  ELSIF v_t.status <> 'published'
     OR EXISTS (
       SELECT 1 FROM tournament_cancellation_requests c
       WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
     ) THEN
    v_hold := NULL;
  ELSIF NOT v_platform OR now() >= prize_claim_deadline(p_tournament_id) THEN
    v_hold := v_sending;
  ELSIF now() >= prize_winner_entry_deadline(p_tournament_id) THEN
    v_hold := v_reserved + v_reviewing;
  ELSIF now() >= tournament_end_instant(p_tournament_id) THEN
    v_hold := GREATEST(v_declared - v_paid_out, v_reserved + v_reviewing);
  ELSE
    v_hold := NULL;
  END IF;

  reason := CASE WHEN v_t.status = 'cancelled'
                 THEN 'tournament_cancelled'::prize_return_reason
                 ELSE 'not_awarded'::prize_return_reason END;
  returnable_cents := CASE
    WHEN v_hold IS NULL THEN 0
    ELSE GREATEST(0, v_funded - v_paid_out - v_returned - v_in_flight - v_hold)
  END;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION queue_prize_pool_return(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pos       record;
  v_ids       uuid[];
  v_weight    bigint[];
  v_cap       integer[];
  v_take      integer[];
  v_remaining integer;
  v_round     integer;
  v_open_w    bigint;
  v_step      integer;
  v_given     integer;
  v_n         integer;
  i           integer;
  v_return_id uuid;
  v_queued    jsonb := '[]'::jsonb;
BEGIN
  PERFORM 1 FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_pos FROM prize_pool_returnable(p_tournament_id);
  v_remaining := COALESCE(v_pos.returnable_cents, 0);

  IF v_remaining > 0 THEN
    SELECT array_agg(f.id ORDER BY f.paid_at, f.id),
           array_agg(f.amount_cents::bigint ORDER BY f.paid_at, f.id),
           array_agg(
             (f.amount_cents - COALESCE((
               SELECT SUM(r.amount_cents) FROM prize_returns r WHERE r.prize_funding_id = f.id
             ), 0))::integer
             ORDER BY f.paid_at, f.id)
      INTO v_ids, v_weight, v_cap
      FROM prize_fundings f
      WHERE f.tournament_id = p_tournament_id
        AND f.status = 'paid';

    v_n := COALESCE(array_length(v_ids, 1), 0);
    v_take := array_fill(0, ARRAY[GREATEST(v_n, 1)]);

    WHILE v_remaining > 0 LOOP
      v_open_w := 0;
      FOR i IN 1..v_n LOOP
        IF v_cap[i] - v_take[i] > 0 THEN
          v_open_w := v_open_w + v_weight[i];
        END IF;
      END LOOP;
      EXIT WHEN v_open_w = 0;

      v_round := v_remaining;
      v_given := 0;
      FOR i IN 1..v_n LOOP
        IF v_cap[i] - v_take[i] > 0 THEN
          v_step := LEAST(v_cap[i] - v_take[i], (v_round * v_weight[i] / v_open_w)::integer);
          v_take[i] := v_take[i] + v_step;
          v_given := v_given + v_step;
        END IF;
      END LOOP;
      v_remaining := v_remaining - v_given;

      IF v_given = 0 THEN
        FOR i IN 1..v_n LOOP
          EXIT WHEN v_remaining = 0;
          IF v_cap[i] - v_take[i] > 0 THEN
            v_take[i] := v_take[i] + 1;
            v_remaining := v_remaining - 1;
          END IF;
        END LOOP;
      END IF;
    END LOOP;

    FOR i IN 1..v_n LOOP
      CONTINUE WHEN v_take[i] = 0;
      INSERT INTO prize_returns (tournament_id, prize_funding_id, amount_cents, reason)
        VALUES (p_tournament_id, v_ids[i], v_take[i], v_pos.reason)
        RETURNING id INTO v_return_id;
      v_queued := v_queued || jsonb_build_object(
        'return_id', v_return_id,
        'prize_funding_id', v_ids[i],
        'amount_cents', v_take[i]
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'tournament_id', p_tournament_id,
    'reason', v_pos.reason,
    'queued', v_queued,
    'total_cents', COALESCE((
      SELECT SUM((q->>'amount_cents')::integer) FROM jsonb_array_elements(v_queued) q
    ), 0)
  );
END;
$$;

CREATE OR REPLACE FUNCTION list_prize_pool_return_candidates()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT f.tournament_id
  FROM prize_fundings f
  WHERE f.status = 'paid'
    AND (SELECT p.returnable_cents FROM prize_pool_returnable(f.tournament_id) p) > 0
  ORDER BY f.tournament_id;
$$;

CREATE OR REPLACE FUNCTION list_unfired_prize_returns(
  p_min_age interval,
  p_limit   integer
)
RETURNS TABLE (
  return_id     uuid,
  tournament_id uuid,
  queued_at     timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.id, r.tournament_id, r.queued_at
  FROM prize_returns r
  JOIN prize_fundings f ON f.id = r.prize_funding_id
   AND f.chip_transaction_id IS NOT NULL
  WHERE r.processed_at IS NULL
    AND r.chip_refund_id IS NULL
    AND r.last_fired_at IS NULL
    AND r.queued_at <= now() - p_min_age
  ORDER BY r.queued_at, r.id
  LIMIT p_limit;
$$;

-- Returns {"claimed": true, "chip_purchase_id", "amount_cents",
-- "purchase_total_cents", "already_refunded_cents"} or {"claimed": false,
-- "reason": settled | in_flight | no_purchase | not_found}.
-- already_refunded_cents is what earlier settled returns took back from the
-- same purchase, so the caller can tell whether CHIP already holds this one.
CREATE OR REPLACE FUNCTION claim_prize_return_fire(
  p_return_id uuid,
  p_min_age   interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_return   prize_returns;
  v_funding  prize_fundings;
  v_refunded integer;
BEGIN
  SELECT * INTO v_return FROM prize_returns WHERE id = p_return_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_return.processed_at IS NOT NULL OR v_return.chip_refund_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'settled');
  END IF;

  IF NOT refund_fire_due(v_return.last_fired_at, p_min_age) THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'in_flight');
  END IF;

  SELECT * INTO v_funding FROM prize_fundings WHERE id = v_return.prize_funding_id;
  IF v_funding.chip_transaction_id IS NULL OR v_funding.status <> 'paid' THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'no_purchase');
  END IF;

  SELECT COALESCE(SUM(r.amount_cents), 0)::integer INTO v_refunded
    FROM prize_returns r
    WHERE r.prize_funding_id = v_funding.id
      AND r.id <> v_return.id
      AND r.processed_at IS NOT NULL
      AND r.manual_reference IS NULL;

  UPDATE prize_returns SET last_fired_at = now() WHERE id = p_return_id;

  RETURN jsonb_build_object(
    'claimed', true,
    'chip_purchase_id', v_funding.chip_transaction_id,
    'amount_cents', v_return.amount_cents,
    'purchase_total_cents', v_funding.amount_cents,
    'already_refunded_cents', v_refunded
  );
END;
$$;

CREATE OR REPLACE FUNCTION book_prize_return(
  p_tournament_id  uuid,
  p_amount_cents   integer,
  p_chip_refund_id varchar(255),
  p_payment_method varchar(50)
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payment_id uuid;
BEGIN
  INSERT INTO payments (
    type, tournament_id, user_id, organization_id,
    gross_amount_cents, platform_fee_cents, net_amount_cents, currency,
    payment_method, chip_transaction_id, status, paid_at
  )
  SELECT 'prize_return', t.id, NULL, t.organization_id,
         p_amount_cents, 0, p_amount_cents, 'MYR',
         p_payment_method, p_chip_refund_id, 'paid', now()
  FROM tournaments t
  WHERE t.id = p_tournament_id
  RETURNING id INTO v_payment_id;

  RETURN v_payment_id;
END;
$$;

-- Idempotent, as settle_refund: a return already processed is a no-op, a
-- failure leaves it pending for a retry (failed_at stamped once), and a late
-- success beats an earlier failure. newly_settled / newly_failed say whether
-- this call did the work, so the funder and the admins hear once.
CREATE OR REPLACE FUNCTION settle_prize_return(
  p_return_id      uuid,
  p_chip_refund_id varchar(255),
  p_paid           boolean,
  p_payment_method varchar(50) DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_return     prize_returns;
  v_payment_id uuid;
BEGIN
  SELECT * INTO v_return FROM prize_returns WHERE id = p_return_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize return % not found', p_return_id USING ERRCODE = 'P0002';
  END IF;

  IF v_return.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'return_id', v_return.id,
      'tournament_id', v_return.tournament_id,
      'already_processed', true,
      'newly_settled', false,
      'newly_failed', false
    );
  END IF;

  IF p_paid THEN
    v_payment_id := book_prize_return(v_return.tournament_id, v_return.amount_cents, p_chip_refund_id, p_payment_method);
    UPDATE prize_returns
      SET chip_refund_id = p_chip_refund_id,
          payment_id     = v_payment_id,
          processed_at   = now()
      WHERE id = p_return_id;
  ELSE
    UPDATE prize_returns
      SET failed_at = COALESCE(failed_at, now())
      WHERE id = p_return_id;
  END IF;

  RETURN jsonb_build_object(
    'return_id', v_return.id,
    'tournament_id', v_return.tournament_id,
    'already_processed', false,
    'newly_settled', p_paid,
    'newly_failed', NOT p_paid AND v_return.failed_at IS NULL
  );
END;
$$;

-- Raises PRIZE_RETURN_NOT_RECORDABLE: settled | in_flight (P0001) or P0002.
CREATE OR REPLACE FUNCTION record_manual_prize_return(
  p_return_id uuid,
  p_admin_id  uuid,
  p_reference text,
  p_min_age   interval
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_return     prize_returns;
  v_payment_id uuid;
BEGIN
  IF p_reference IS NULL OR btrim(p_reference) = '' THEN
    RAISE EXCEPTION 'PRIZE_RETURN_REFERENCE_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_return FROM prize_returns WHERE id = p_return_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize return % not found', p_return_id USING ERRCODE = 'P0002';
  END IF;

  IF v_return.processed_at IS NOT NULL OR v_return.chip_refund_id IS NOT NULL THEN
    RAISE EXCEPTION 'PRIZE_RETURN_NOT_RECORDABLE: settled' USING ERRCODE = 'P0001';
  END IF;
  IF NOT refund_fire_due(v_return.last_fired_at, p_min_age) THEN
    RAISE EXCEPTION 'PRIZE_RETURN_NOT_RECORDABLE: in_flight' USING ERRCODE = 'P0001';
  END IF;

  v_payment_id := book_prize_return(v_return.tournament_id, v_return.amount_cents, NULL, 'manual');
  UPDATE prize_returns
    SET payment_id       = v_payment_id,
        processed_at     = now(),
        recorded_by      = p_admin_id,
        manual_reference = btrim(p_reference)
    WHERE id = p_return_id;

  RETURN jsonb_build_object(
    'return_id', v_return.id,
    'tournament_id', v_return.tournament_id,
    'already_processed', false,
    'newly_settled', true,
    'newly_failed', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION list_prize_returns(p_min_age interval)
RETURNS TABLE (
  return_id        uuid,
  tournament_id    uuid,
  tournament_name  varchar(255),
  funder_name      varchar(255),
  funder_email     varchar(255),
  amount_cents     integer,
  reason           prize_return_reason,
  queued_at        timestamptz,
  last_fired_at    timestamptz,
  failed_at        timestamptz,
  processed_at     timestamptz,
  manual_reference text,
  chip_purchase_id varchar(255),
  fire_due         boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.id, t.id, t.name, f.funder_name, f.funder_email, r.amount_cents, r.reason,
         r.queued_at, r.last_fired_at, r.failed_at, r.processed_at, r.manual_reference,
         f.chip_transaction_id,
         r.processed_at IS NULL AND refund_fire_due(r.last_fired_at, p_min_age)
  FROM prize_returns r
  JOIN prize_fundings f ON f.id = r.prize_funding_id
  JOIN tournaments t    ON t.id = r.tournament_id
  WHERE r.processed_at IS NULL
     OR r.processed_at >= now() - interval '30 days'
  ORDER BY (r.processed_at IS NULL) DESC, r.queued_at, r.id;
$$;

REVOKE EXECUTE ON FUNCTION prize_returns_in_flight_cents      FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_pool_position                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION available_prize_pool_cents         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_winner_entry_deadline        FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION prize_pool_returnable              FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION queue_prize_pool_return            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_prize_pool_return_candidates  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_unfired_prize_returns         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION claim_prize_return_fire            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION book_prize_return                  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION settle_prize_return                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION record_manual_prize_return         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION list_prize_returns                 FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION prize_returns_in_flight_cents      TO service_role;
GRANT EXECUTE ON FUNCTION prize_pool_position                TO service_role;
GRANT EXECUTE ON FUNCTION available_prize_pool_cents         TO service_role;
GRANT EXECUTE ON FUNCTION prize_winner_entry_deadline        TO service_role;
GRANT EXECUTE ON FUNCTION prize_pool_returnable              TO service_role;
GRANT EXECUTE ON FUNCTION queue_prize_pool_return            TO service_role;
GRANT EXECUTE ON FUNCTION list_prize_pool_return_candidates  TO service_role;
GRANT EXECUTE ON FUNCTION list_unfired_prize_returns         TO service_role;
GRANT EXECUTE ON FUNCTION claim_prize_return_fire            TO service_role;
GRANT EXECUTE ON FUNCTION book_prize_return                  TO service_role;
GRANT EXECUTE ON FUNCTION settle_prize_return                TO service_role;
GRANT EXECUTE ON FUNCTION record_manual_prize_return         TO service_role;
GRANT EXECUTE ON FUNCTION list_prize_returns                 TO service_role;

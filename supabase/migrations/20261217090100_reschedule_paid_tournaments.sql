-- =============================================================================
-- Rescheduling a paid tournament (#592), part 2.
--
-- From the first paid registration a tournament's dates are locked
-- (guard_tournament_paid_fields). Before this, the only way to move a paid
-- tournament was to cancel it (every player refunded) and publish a new one.
-- Now an organizer can ask for new dates instead:
--
--   1. The organizer files a request: new start and end dates and a reason
--      (tournament_reschedule_requests, inserted by
--      POST /api/v1/organizations/[orgId]/tournaments/[id]/reschedule).
--   2. A platform admin approves or rejects it (review_tournament_reschedule).
--      Approval moves the tournament in the same transaction and opens a
--      choice for every player confirmed at that moment
--      (tournament_reschedule_choices).
--   3. Each of those players keeps their place on the new dates or takes a
--      full refund (choose_reschedule_option) until the choice deadline. A
--      player who doesn't answer keeps their place: nothing moves for them.
--      A refund leaves the tournament: the registration becomes 'withdrawn'
--      and a refunds row (reason 'tournament_rescheduled') is queued, which
--      the refund sweep fires like a cancellation refund.
--
-- Policy (user decisions, 2026-12-10, and the refund policy of 2026-12-09):
--   * Dates only. Venue country and state stay locked from the first payment,
--     so the timezone never changes here.
--   * The new start date is in the future at the venue and at most 6 months
--     after the original start date.
--   * The choice closes 7 days after approval, or at the new start (local
--     midnight at the venue) if that is sooner.
--   * The registration deadline, an early registration close, and every fee
--     tier's valid_until move by the same number of days as the start date.
--
-- Money:
--   * Approval is refused while organizer money has left or is leaving
--     (RESCHEDULE_BLOCKED_BY_PAYOUT), as a cancellation is: the refunds would
--     be paid from money the platform no longer holds.
--   * A pending request or an open choice blocks payouts
--     (tournament_payout_block_reason 'reschedule_pending'), so an early
--     payout can't take money a refund still needs. An unsettled refund
--     already blocks them ('refund_pending').
-- =============================================================================

-- A refunded player leaves the tournament: a withdrawn registration says when,
-- like a cancelled or forfeited one. Otherwise as in 001_tables.sql.
ALTER TABLE registrations
  DROP CONSTRAINT chk_cancelled_fields_consistent,
  ADD CONSTRAINT chk_cancelled_fields_consistent
    CHECK ((status IN ('cancelled_payment', 'forfeited', 'withdrawn')) = (cancelled_at IS NOT NULL));

-- A withdrawn registration is final. Checkout resumes a failed or cancelled
-- registration row by pointing it at a new payment; doing that to a withdrawn
-- one would hang its refund (already queued or settled against the old
-- payment) on the new payment, and the refund sweep would refund the new
-- purchase. The checkout route already refuses a withdrawn registration; this
-- holds for every writer. The sentinel is checkout's own, so start_checkout's
-- caller maps it to the same "already registered" answer.
CREATE OR REPLACE FUNCTION guard_withdrawn_registration()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'withdrawn'
     AND (NEW.status IS DISTINCT FROM OLD.status
          OR NEW.current_payment_id IS DISTINCT FROM OLD.current_payment_id) THEN
    RAISE EXCEPTION 'ALREADY_REGISTERED: participant % withdrew from this tournament with a refund', OLD.user_id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_withdrawn_registration BEFORE UPDATE ON registrations
  FOR EACH ROW EXECUTE FUNCTION guard_withdrawn_registration();

CREATE TYPE reschedule_choice AS ENUM ('keep', 'refund');

CREATE TABLE tournament_reschedule_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id     uuid NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  requested_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  reason            text NOT NULL,
  old_start_date    date NOT NULL,
  old_end_date      date NOT NULL,
  new_start_date    date NOT NULL,
  new_end_date      date NOT NULL,
  status            approval_status NOT NULL DEFAULT 'pending',
  reviewed_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at       timestamptz,
  rejection_reason  text,
  choice_deadline   timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_reschedule_reason CHECK (btrim(reason) <> ''),
  CONSTRAINT chk_reschedule_new_dates_order CHECK (new_end_date >= new_start_date),
  CONSTRAINT chk_reschedule_old_dates_order CHECK (old_end_date >= old_start_date),
  CONSTRAINT chk_reschedule_moves
    CHECK (new_start_date <> old_start_date OR new_end_date <> old_end_date),
  CONSTRAINT chk_reschedule_reviewed_at
    CHECK (reviewed_at IS NULL OR reviewed_at >= created_at),
  CONSTRAINT chk_reschedule_review_shape
    CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CONSTRAINT chk_reschedule_choice_deadline
    CHECK ((status = 'approved') = (choice_deadline IS NOT NULL))
);

COMMENT ON TABLE tournament_reschedule_requests IS
  'An organizer''s request to move a paid tournament''s dates (#592). Approval (review_tournament_reschedule) moves the tournament and opens a keep-or-refund choice for each confirmed player until choice_deadline.';

CREATE UNIQUE INDEX uniq_pending_reschedule_per_tournament
  ON tournament_reschedule_requests (tournament_id)
  WHERE status = 'pending';
CREATE INDEX idx_reschedule_requests_status ON tournament_reschedule_requests (status, created_at);
CREATE INDEX idx_reschedule_requests_tournament ON tournament_reschedule_requests (tournament_id, created_at);

CREATE TABLE tournament_reschedule_choices (
  request_id       uuid NOT NULL REFERENCES tournament_reschedule_requests(id) ON DELETE CASCADE,
  registration_id  uuid NOT NULL REFERENCES registrations(id) ON DELETE RESTRICT,
  choice           reschedule_choice,
  chosen_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  chosen_at        timestamptz,
  refund_id        uuid REFERENCES refunds(id) ON DELETE RESTRICT,
  PRIMARY KEY (request_id, registration_id),

  CONSTRAINT chk_reschedule_choice_shape
    CHECK ((choice IS NULL) = (chosen_at IS NULL)),
  CONSTRAINT chk_reschedule_choice_refund
    CHECK (refund_id IS NULL OR choice = 'refund')
);

COMMENT ON TABLE tournament_reschedule_choices IS
  'One row per player confirmed when a reschedule was approved (#592). choice NULL = no answer yet, which counts as keep once the deadline passes.';

CREATE INDEX idx_reschedule_choices_registration ON tournament_reschedule_choices (registration_id);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON tournament_reschedule_requests
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON tournament_reschedule_requests
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

-- Writes in the app go through the service-role client. As for cancellation
-- requests, these are defence in depth: the organization can read its own
-- requests, platform admins everything, and a player the choices on their own
-- registrations (or a dependent's).
ALTER TABLE tournament_reschedule_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE tournament_reschedule_choices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org members can view own reschedule requests"
ON tournament_reschedule_requests FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = tournament_reschedule_requests.tournament_id
      AND has_org_permission(app_user_id(), t.organization_id, 'tournament.view')
  )
);

CREATE POLICY "Platform admins full access to reschedule requests"
ON tournament_reschedule_requests FOR ALL
USING (has_global_permission(app_user_id(), 'platform.manage'));

CREATE POLICY "Players can view reschedule choices of own registrations"
ON tournament_reschedule_choices FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.id = tournament_reschedule_choices.registration_id
      AND can_act_for(r.user_id)
  )
);

CREATE POLICY "Platform admins full access to reschedule choices"
ON tournament_reschedule_choices FOR ALL
USING (has_global_permission(app_user_id(), 'platform.manage'));

REVOKE INSERT, UPDATE, DELETE ON tournament_reschedule_requests FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON tournament_reschedule_choices FROM anon, authenticated;

-- =============================================
-- TOURNAMENT EDIT FREEZE (paid-registration stage)
-- As in 20261207090100_commission_schedule.sql, with one deliberate way
-- through: review_tournament_reschedule sets app.reschedule_tournament_id to
-- the tournament it is moving, for its own UPDATE only, and that lets the
-- dates and the fee tiers' valid_until change. Nothing else is let through,
-- and only for that tournament. set_config(..., true) is transaction-local,
-- and the function clears it again straight after its UPDATE.
-- =============================================
CREATE OR REPLACE FUNCTION guard_tournament_paid_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_changed text[] := ARRAY[]::text[];
  v_rescheduling boolean :=
    COALESCE(current_setting('app.reschedule_tournament_id', true), '') = NEW.id::text;
BEGIN
  -- What it costs and what can be won.
  IF NEW.entry_fees IS DISTINCT FROM OLD.entry_fees
     AND NOT (v_rescheduling AND entry_fees_without_validity(NEW.entry_fees) IS NOT DISTINCT FROM entry_fees_without_validity(OLD.entry_fees)) THEN
    v_changed := array_append(v_changed, 'entry_fees');
  END IF;
  IF NEW.prizes IS DISTINCT FROM OLD.prizes THEN
    v_changed := array_append(v_changed, 'prizes');
  END IF;
  -- Increase-only: a raise opens more places and is allowed. (NOT NULL, so a
  -- plain comparison is enough.)
  IF NEW.max_participants < OLD.max_participants THEN
    v_changed := array_append(v_changed, 'max_participants (can only increase)');
  END IF;
  -- Who the money goes to. Players who paid did so knowing who was running the
  -- event, so a nomination still unaccepted at the first payment simply lapses:
  -- the payout stays with the organizing org.
  IF NEW.beneficiary_organization_id IS DISTINCT FROM OLD.beneficiary_organization_id THEN
    v_changed := array_append(v_changed, 'beneficiary_organization_id');
  END IF;
  IF NEW.beneficiary_accepted_at IS DISTINCT FROM OLD.beneficiary_accepted_at THEN
    v_changed := array_append(v_changed, 'beneficiary_accepted_at');
  END IF;
  -- When and where. Moving the dates after taking payment goes through an
  -- approved reschedule (review_tournament_reschedule), never an edit.
  IF NEW.start_date IS DISTINCT FROM OLD.start_date AND NOT v_rescheduling THEN
    v_changed := array_append(v_changed, 'start_date');
  END IF;
  IF NEW.end_date IS DISTINCT FROM OLD.end_date AND NOT v_rescheduling THEN
    v_changed := array_append(v_changed, 'end_date');
  END IF;
  IF NEW.venue_country IS DISTINCT FROM OLD.venue_country THEN
    v_changed := array_append(v_changed, 'venue_country');
  END IF;
  IF NEW.venue_state IS DISTINCT FROM OLD.venue_state THEN
    v_changed := array_append(v_changed, 'venue_state');
  END IF;
  IF NEW.timezone IS DISTINCT FROM OLD.timezone THEN
    v_changed := array_append(v_changed, 'timezone');
  END IF;
  -- What kind of event, and who may enter.
  IF NEW.format IS DISTINCT FROM OLD.format THEN
    v_changed := array_append(v_changed, 'format');
  END IF;
  IF NEW.time_control IS DISTINCT FROM OLD.time_control THEN
    v_changed := array_append(v_changed, 'time_control');
  END IF;
  IF NEW.is_fide_rated IS DISTINCT FROM OLD.is_fide_rated THEN
    v_changed := array_append(v_changed, 'is_fide_rated');
  END IF;
  IF NEW.is_mcf_rated IS DISTINCT FROM OLD.is_mcf_rated THEN
    v_changed := array_append(v_changed, 'is_mcf_rated');
  END IF;
  IF NEW.restrictions IS DISTINCT FROM OLD.restrictions THEN
    v_changed := array_append(v_changed, 'restrictions');
  END IF;

  IF array_length(v_changed, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = NEW.id
      AND p.type = 'registration'
      AND p.status = 'paid'
  ) THEN
    RAISE EXCEPTION
      'tournament % has paid registrations; these fields are locked: %',
      NEW.id, array_to_string(v_changed, ', ')
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

-- entry_fees with every additional tier's valid_until removed: what the guard
-- compares while a reschedule moves those dates, so nothing else in the fees
-- can change with them.
CREATE OR REPLACE FUNCTION entry_fees_without_validity(p_fees jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_fees -> 'additional') = 'array' THEN
      jsonb_set(p_fees, '{additional}', COALESCE((
        SELECT jsonb_agg(CASE WHEN jsonb_typeof(e) = 'object' THEN e - 'valid_until' ELSE e END ORDER BY ord)
        FROM jsonb_array_elements(p_fees -> 'additional') WITH ORDINALITY AS x(e, ord)
      ), '[]'::jsonb))
    ELSE p_fees
  END;
$$;

-- entry_fees with every additional tier's valid_until moved by p_days. A tier
-- without one (or with JSON null) is left as it is. Written back in the shape
-- the wizard stores (an ISO instant with an explicit offset).
CREATE OR REPLACE FUNCTION shift_entry_fee_validity(p_fees jsonb, p_days integer)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_fees -> 'additional') = 'array' THEN
      jsonb_set(p_fees, '{additional}', COALESCE((
        SELECT jsonb_agg(
          CASE
            WHEN jsonb_typeof(e) = 'object' AND jsonb_typeof(e -> 'valid_until') = 'string' THEN
              jsonb_set(e, '{valid_until}', to_jsonb(to_char(
                ((e ->> 'valid_until')::timestamptz + make_interval(days => p_days)) AT TIME ZONE 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS"+00:00"'
              )))
            ELSE e
          END
          ORDER BY ord)
        FROM jsonb_array_elements(p_fees -> 'additional') WITH ORDINALITY AS x(e, ord)
      ), '[]'::jsonb))
    ELSE p_fees
  END;
$$;

-- =============================================
-- REVIEW TOURNAMENT RESCHEDULE
-- A platform admin approves or rejects an organizer's request to move a paid
-- tournament. Approve, in one transaction under the tournament lock:
--   * re-checks the request still applies: the tournament is published, hasn't
--     started, still has the dates the request was filed against, and the new
--     start is in the future and within 6 months of the original start;
--   * refuses while organizer money has left or is leaving;
--   * moves start_date, end_date, registration_deadline, an early close and
--     the fee tiers' valid_until by the start date's shift;
--   * opens a keep-or-refund choice for every confirmed, paid player;
--   * sets the choice deadline: 7 days from now, or the new start if sooner.
-- Reject records the reason and changes nothing else.
--
-- Errors: P0002 not found; P0001 already reviewed; P0001 with a sentinel:
--   RESCHEDULE_NOT_ALLOWED: <tournament_not_published | tournament_started |
--     dates_changed | new_start_not_future | new_start_too_late>
--   RESCHEDULE_BLOCKED_BY_PAYOUT: <detail>
-- =============================================
CREATE OR REPLACE FUNCTION review_tournament_reschedule(
  p_request_id        uuid,
  p_reviewer_id       uuid,
  p_action            text,
  p_rejection_reason  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request      tournament_reschedule_requests;
  v_tournament   tournaments;
  v_now          timestamptz := now();
  v_shift        integer;
  v_new_deadline timestamptz;
  v_choice_until timestamptz;
  v_choices      integer := 0;
BEGIN
  IF p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'action must be approve or reject' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_request
    FROM tournament_reschedule_requests
    WHERE id = p_request_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'reschedule request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'reschedule request % already reviewed', p_request_id USING ERRCODE = 'P0001';
  END IF;

  IF p_action = 'reject' THEN
    IF p_rejection_reason IS NULL OR btrim(p_rejection_reason) = '' THEN
      RAISE EXCEPTION 'a rejection reason is required' USING ERRCODE = '22023';
    END IF;

    UPDATE tournament_reschedule_requests
      SET status = 'rejected',
          reviewed_by = p_reviewer_id,
          reviewed_at = v_now,
          rejection_reason = btrim(p_rejection_reason)
      WHERE id = p_request_id;

    RETURN jsonb_build_object(
      'id', v_request.id,
      'tournament_id', v_request.tournament_id,
      'status', 'rejected',
      'reviewed_at', v_now
    );
  END IF;

  SELECT * INTO v_tournament
    FROM tournaments
    WHERE id = v_request.tournament_id
    FOR UPDATE;

  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF (v_tournament.start_date::timestamp AT TIME ZONE v_tournament.timezone) <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: tournament_started' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.start_date <> v_request.old_start_date
     OR v_tournament.end_date <> v_request.old_end_date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: dates_changed' USING ERRCODE = 'P0001';
  END IF;
  IF (v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone) <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_not_future' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.new_start_date > (v_request.old_start_date + interval '6 months')::date THEN
    RAISE EXCEPTION 'RESCHEDULE_NOT_ALLOWED: new_start_too_late' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = v_tournament.id
      AND p.type = 'organizer_payout'
      AND p.status = 'paid'
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_BLOCKED_BY_PAYOUT: a payout has been sent' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM payouts po
    WHERE po.tournament_id = v_tournament.id AND po.status = 'processing'
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_BLOCKED_BY_PAYOUT: a payout is being sent' USING ERRCODE = 'P0001';
  END IF;

  v_shift := v_request.new_start_date - v_request.old_start_date;
  v_new_deadline := v_tournament.registration_deadline + make_interval(days => v_shift);
  IF v_tournament.published_at IS NOT NULL AND v_new_deadline < v_tournament.published_at THEN
    v_new_deadline := v_tournament.published_at;
  END IF;
  IF v_new_deadline > v_request.new_start_date::timestamptz THEN
    v_new_deadline := v_request.new_start_date::timestamptz;
  END IF;

  PERFORM set_config('app.reschedule_tournament_id', v_tournament.id::text, true);

  UPDATE tournaments
    SET start_date = v_request.new_start_date,
        end_date = v_request.new_end_date,
        registration_deadline = v_new_deadline,
        registration_closed_at = CASE
          WHEN registration_closed_at IS NULL THEN NULL
          WHEN registration_closed_at >= registration_deadline THEN v_new_deadline
          ELSE LEAST(registration_closed_at, v_new_deadline)
        END,
        entry_fees = shift_entry_fee_validity(entry_fees, v_shift)
    WHERE id = v_tournament.id;

  PERFORM set_config('app.reschedule_tournament_id', '', true);

  v_choice_until := LEAST(
    v_now + interval '7 days',
    v_request.new_start_date::timestamp AT TIME ZONE v_tournament.timezone
  );

  UPDATE tournament_reschedule_requests
    SET status = 'approved',
        reviewed_by = p_reviewer_id,
        reviewed_at = v_now,
        rejection_reason = NULL,
        choice_deadline = v_choice_until
    WHERE id = p_request_id;

  INSERT INTO tournament_reschedule_choices (request_id, registration_id)
  SELECT p_request_id, r.id
  FROM registrations r
  JOIN payments p ON p.id = r.current_payment_id
  WHERE r.tournament_id = v_tournament.id
    AND r.status = 'confirmed'
    AND p.type = 'registration'
    AND p.status = 'paid';
  GET DIAGNOSTICS v_choices = ROW_COUNT;

  RETURN jsonb_build_object(
    'id', v_request.id,
    'tournament_id', v_request.tournament_id,
    'status', 'approved',
    'reviewed_at', v_now,
    'choice_deadline', v_choice_until,
    'old_start_date', v_request.old_start_date,
    'old_end_date', v_request.old_end_date,
    'new_start_date', v_request.new_start_date,
    'new_end_date', v_request.new_end_date,
    'choices_opened', v_choices
  );
END;
$$;

-- =============================================
-- CHOOSE RESCHEDULE OPTION
-- A player (or their guardian) answers the choice an approved reschedule
-- opened on their registration:
--   keep    stays on the new dates. May still be changed to refund before the
--           deadline.
--   refund  final. Queues a full refund of what the registration's paid
--           payment charged (reason 'tournament_rescheduled', fired by the
--           refund sweep) and withdraws the registration, freeing the seat.
-- p_actor_id is checked here as well as in the route: the participant, or an
-- active guardian of theirs.
--
-- Errors: P0002 no choice on this registration; P0001 with a sentinel:
--   RESCHEDULE_CHOICE_FORBIDDEN
--   RESCHEDULE_CHOICE_CLOSED: <deadline_passed | already_refunded |
--     tournament_cancelled | registration_not_confirmed>
-- =============================================
CREATE OR REPLACE FUNCTION choose_reschedule_option(
  p_registration_id uuid,
  p_actor_id        uuid,
  p_choice          reschedule_choice
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_choice        tournament_reschedule_choices;
  v_request       tournament_reschedule_requests;
  v_registration  registrations;
  v_status        tournament_status;
  v_amount        integer;
  v_refund_id     uuid;
  v_now           timestamptz := now();
BEGIN
  IF p_choice IS NULL THEN
    RAISE EXCEPTION 'a choice is required' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_choice
    FROM tournament_reschedule_choices c
    JOIN tournament_reschedule_requests q ON q.id = c.request_id
    WHERE c.registration_id = p_registration_id
      AND q.status = 'approved'
    ORDER BY q.reviewed_at DESC
    LIMIT 1
    FOR UPDATE OF c;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no reschedule choice for registration %', p_registration_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_request FROM tournament_reschedule_requests WHERE id = v_choice.request_id;

  SELECT * INTO v_registration FROM registrations WHERE id = p_registration_id FOR UPDATE;

  IF p_actor_id IS NULL OR NOT (
    p_actor_id = v_registration.user_id
    OR EXISTS (
      SELECT 1 FROM guardianships g
      WHERE g.guardian_user_id = p_actor_id
        AND g.dependent_user_id = v_registration.user_id
        AND g.status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_FORBIDDEN' USING ERRCODE = 'P0001';
  END IF;

  IF v_choice.choice = 'refund' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: already_refunded' USING ERRCODE = 'P0001';
  END IF;
  IF v_request.choice_deadline <= v_now THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: deadline_passed' USING ERRCODE = 'P0001';
  END IF;

  SELECT status INTO v_status FROM tournaments WHERE id = v_registration.tournament_id;
  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_registration.status <> 'confirmed' THEN
    RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: registration_not_confirmed' USING ERRCODE = 'P0001';
  END IF;

  IF p_choice = 'refund' THEN
    SELECT p.gross_amount_cents INTO v_amount
      FROM payments p
      WHERE p.id = v_registration.current_payment_id
        AND p.type = 'registration'
        AND p.status = 'paid';

    IF v_amount IS NULL THEN
      RAISE EXCEPTION 'RESCHEDULE_CHOICE_CLOSED: registration_not_confirmed' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO refunds (
      registration_id, refund_amount_cents, reason, status, requested_by, requested_at
    )
    VALUES (p_registration_id, v_amount, 'tournament_rescheduled', 'pending', p_actor_id, v_now)
    ON CONFLICT (registration_id) WHERE (status <> 'rejected') DO NOTHING
    RETURNING id INTO v_refund_id;

    IF v_refund_id IS NULL THEN
      SELECT id INTO v_refund_id
        FROM refunds
        WHERE registration_id = p_registration_id AND status <> 'rejected';
    END IF;

    UPDATE registrations
      SET status = 'withdrawn',
          cancelled_at = v_now,
          cancellation_reason = 'Took a refund after the tournament was rescheduled'
      WHERE id = p_registration_id;
  END IF;

  UPDATE tournament_reschedule_choices
    SET choice = p_choice,
        chosen_by = p_actor_id,
        chosen_at = v_now,
        refund_id = v_refund_id
    WHERE request_id = v_choice.request_id
      AND registration_id = p_registration_id;

  RETURN jsonb_build_object(
    'registration_id', p_registration_id,
    'tournament_id', v_registration.tournament_id,
    'request_id', v_choice.request_id,
    'choice', p_choice,
    'refund_id', v_refund_id,
    'chosen_at', v_now
  );
END;
$$;

-- =============================================
-- LIST UNFIRED CANCELLATION REFUNDS (#496, #592)
-- As in 006_payment_functions.sql, but a refund a player took after a
-- reschedule (reason 'tournament_rescheduled') is fired too, on a tournament
-- that isn't cancelled. Any other refund on a live tournament is still left
-- out.
-- =============================================
CREATE OR REPLACE FUNCTION list_unfired_cancellation_refunds(
  p_min_age interval,
  p_limit   integer
)
RETURNS TABLE (
  refund_id     uuid,
  tournament_id uuid,
  requested_at  timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT rf.id, t.id, rf.requested_at
  FROM refunds rf
  JOIN registrations r     ON r.id = rf.registration_id
  JOIN tournaments t       ON t.id = r.tournament_id
  JOIN payments p          ON p.id = r.current_payment_id
   AND p.type = 'registration'
   AND p.status = 'paid'
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
   AND a.chip_purchase_id IS NOT NULL
  WHERE (t.status = 'cancelled' OR rf.reason = 'tournament_rescheduled')
    AND rf.status = 'pending'
    AND rf.processed_at IS NULL
    AND rf.chip_refund_id IS NULL
    AND rf.last_fired_at IS NULL
    AND rf.requested_at <= now() - p_min_age
  ORDER BY rf.requested_at, rf.id
  LIMIT p_limit;
$$;

-- tournament_payout_block_reason gains 'reschedule_pending': a reschedule
-- request under review, or an approved one whose players can still choose a
-- refund. Otherwise as in 20261216090100_chargebacks.sql.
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
      JOIN registrations r ON r.id = rf.registration_id
      WHERE r.tournament_id = p_tournament_id
        AND rf.status <> 'rejected'
        AND rf.processed_at IS NULL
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

REVOKE EXECUTE ON FUNCTION review_tournament_reschedule FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION choose_reschedule_option     FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION review_tournament_reschedule TO service_role;
GRANT EXECUTE ON FUNCTION choose_reschedule_option     TO service_role;

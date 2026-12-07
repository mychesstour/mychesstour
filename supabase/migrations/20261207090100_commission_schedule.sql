-- =============================================================================
-- Commission schedule (#856, part of #850).
--
-- Platform admins can change the commission (#857), so the rate can't be a
-- column default any more. Rate changes are stored with the moment they take
-- effect, and each tournament's rate is fixed when it's published.
--
--   commission_rates  one row per scheduled change: rate, effective_at, who
--     scheduled it and when, and who cancelled it if anyone did. Seeded with
--     8% effective now, which replaces the column default from #851. Rows are
--     written only by the two functions below. Platform admins can read them.
--
--   commission_rate_at(at)  the rate in effect at that moment: the latest
--     uncancelled change effective at or before it.
--
--   schedule_commission_change(rate, effective_at, admin_id)  platform admins
--     only, checked in the function so no API path can get around it:
--       * one pending change at a time. A change that hasn't taken effect yet
--         has to be cancelled before another is scheduled, so "increase"
--         always means higher than the rate in effect now.
--       * an increase takes effect at least 28 days after it's scheduled.
--       * a reduction takes effect at any time. A date in the past (today at
--         00:00 Malaysia time, say) takes effect now, so the history never
--         shows a rate as in effect before it was scheduled.
--       * the rate in effect now is refused as no change at all.
--     A NULL effective_at means now.
--
--   cancel_commission_change(id, admin_id)  platform admins only. Cancels a
--     change that hasn't taken effect yet.
--
--   tournaments.commission_rate  no default, and NULL while the tournament is
--     a draft. fix_commission_rate sets it to commission_rate_at(now()) when a
--     tournament leaves draft (published, or pending_funding for a
--     platform-distributed prize pool, #523), and refuses any change to it
--     after that, whether or not anyone has registered. The trigger also
--     covers a row inserted already published, and an org member writing
--     through PostgREST, which 004_rls.sql allows.
--
--   guard_tournament_paid_fields  drops its commission_rate check, which the
--     publish freeze now covers. Body otherwise unchanged from
--     003_functions_triggers.sql.
-- =============================================================================

CREATE TABLE commission_rates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rate         numeric(5,2) NOT NULL,
  effective_at timestamptz NOT NULL,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  -- clock_timestamp, not now(): two changes made in one transaction still
  -- order by when each was made (commission_rate_at's tie-break).
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES users(id) ON DELETE SET NULL,

  CONSTRAINT chk_commission_rates_rate
    CHECK (rate >= 0 AND rate <= 100),
  CONSTRAINT chk_commission_rates_cancelled_by
    CHECK (cancelled_by IS NULL OR cancelled_at IS NOT NULL)
);

COMMENT ON TABLE commission_rates IS
  'Platform commission schedule (#856). The rate in effect at a moment is commission_rate_at(moment). Written only by schedule_commission_change and cancel_commission_change.';

CREATE INDEX idx_commission_rates_effective
  ON commission_rates (effective_at DESC, created_at DESC)
  WHERE cancelled_at IS NULL;

ALTER TABLE commission_rates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view the commission schedule"
ON commission_rates FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON commission_rates
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

INSERT INTO commission_rates (rate, effective_at) VALUES (8, now());

-- =============================================
-- COMMISSION RATE AT A MOMENT
-- A cancelled change never took effect (cancel_commission_change refuses one
-- that has), so it is skipped at every moment.
-- =============================================
CREATE FUNCTION commission_rate_at(p_at timestamptz)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT rate
  FROM commission_rates
  WHERE cancelled_at IS NULL
    AND effective_at <= p_at
  ORDER BY effective_at DESC, created_at DESC
  LIMIT 1;
$$;

-- =============================================
-- SCHEDULE A COMMISSION CHANGE
-- Errors (all but the first are P0001):
--   COMMISSION_FORBIDDEN (42501)         p_admin_id lacks platform.manage
--   INVALID_COMMISSION_RATE (22023)      not 0-100 with at most 2 decimals
--   COMMISSION_CHANGE_PENDING            another change hasn't taken effect
--   COMMISSION_RATE_UNCHANGED            the rate in effect now
--   COMMISSION_INCREASE_TOO_SOON         an increase under 28 days out
-- The table lock makes concurrent calls take turns, so two can't both find
-- nothing pending.
-- =============================================
CREATE FUNCTION schedule_commission_change(
  p_rate         numeric,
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
  v_current   numeric;
  v_effective timestamptz;
  v_row       commission_rates;
BEGIN
  IF p_admin_id IS NULL OR NOT has_global_permission(p_admin_id, 'platform.manage') THEN
    RAISE EXCEPTION 'COMMISSION_FORBIDDEN: only a platform admin can change the commission'
      USING ERRCODE = '42501';
  END IF;

  IF p_rate IS NULL OR p_rate < 0 OR p_rate > 100 OR p_rate <> round(p_rate, 2) THEN
    RAISE EXCEPTION 'INVALID_COMMISSION_RATE: the rate must be between 0 and 100 with at most 2 decimal places, got %', p_rate
      USING ERRCODE = '22023';
  END IF;

  LOCK TABLE commission_rates IN SHARE ROW EXCLUSIVE MODE;

  SELECT * INTO v_pending
  FROM commission_rates
  WHERE cancelled_at IS NULL
    AND effective_at > now()
  ORDER BY effective_at
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_PENDING: a change to % takes effect at %; cancel it first',
      v_pending.rate, v_pending.effective_at
      USING ERRCODE = 'P0001';
  END IF;

  v_effective := GREATEST(COALESCE(p_effective_at, now()), now());
  v_current   := commission_rate_at(now());

  IF p_rate = v_current THEN
    RAISE EXCEPTION 'COMMISSION_RATE_UNCHANGED: the commission is already %', v_current
      USING ERRCODE = 'P0001';
  END IF;

  IF p_rate > v_current AND v_effective < now() + interval '28 days' THEN
    RAISE EXCEPTION 'COMMISSION_INCREASE_TOO_SOON: an increase from % to % can take effect no earlier than %',
      v_current, p_rate, now() + interval '28 days'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO commission_rates (rate, effective_at, created_by)
  VALUES (p_rate, v_effective, p_admin_id)
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- =============================================
-- CANCEL A COMMISSION CHANGE
-- Errors:
--   COMMISSION_FORBIDDEN (42501)              p_admin_id lacks platform.manage
--   (P0002)                                   no such change
--   COMMISSION_CHANGE_ALREADY_CANCELLED       (P0001)
--   COMMISSION_CHANGE_IN_EFFECT               (P0001) it has taken effect;
--                                             schedule a new change instead
-- =============================================
CREATE FUNCTION cancel_commission_change(
  p_change_id uuid,
  p_admin_id  uuid
)
RETURNS commission_rates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row commission_rates;
BEGIN
  IF p_admin_id IS NULL OR NOT has_global_permission(p_admin_id, 'platform.manage') THEN
    RAISE EXCEPTION 'COMMISSION_FORBIDDEN: only a platform admin can change the commission'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM commission_rates WHERE id = p_change_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'commission change % not found', p_change_id USING ERRCODE = 'P0002';
  END IF;

  IF v_row.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_ALREADY_CANCELLED: the change to % was cancelled at %',
      v_row.rate, v_row.cancelled_at
      USING ERRCODE = 'P0001';
  END IF;

  IF v_row.effective_at <= now() THEN
    RAISE EXCEPTION 'COMMISSION_CHANGE_IN_EFFECT: the change to % took effect at %; schedule a new change instead',
      v_row.rate, v_row.effective_at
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

REVOKE EXECUTE ON FUNCTION schedule_commission_change(numeric, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION cancel_commission_change(uuid, uuid)                   FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION schedule_commission_change(numeric, timestamptz, uuid) TO service_role;
GRANT  EXECUTE ON FUNCTION cancel_commission_change(uuid, uuid)                   TO service_role;

-- =============================================
-- TOURNAMENTS: THE RATE IS FIXED AT PUBLISH
-- Drafts lose the rate they were given by the old default; it is set again
-- when they're published.
-- =============================================
ALTER TABLE tournaments
  ALTER COLUMN commission_rate DROP DEFAULT,
  ALTER COLUMN commission_rate DROP NOT NULL;

UPDATE tournaments SET commission_rate = NULL WHERE status = 'draft';

ALTER TABLE tournaments
  ADD CONSTRAINT chk_commission_rate_fixed
    CHECK (status = 'draft' OR commission_rate IS NOT NULL);

COMMENT ON COLUMN tournaments.commission_rate IS
  'MCT''s commission (%), taken from the organizer''s revenue. NULL while a draft; fixed to commission_rate_at(now()) when the tournament leaves draft, and never changed after that (fix_commission_rate, #856).';

-- A rate is "fixed" once it is set, rather than whenever the status isn't
-- draft, so a tournament that somehow went back to draft would keep its rate
-- and not pick up a new one on the next publish. Inside the function only:
-- a SECURITY DEFINER trigger can read commission_rates for an org member
-- writing through RLS.
CREATE FUNCTION fix_tournament_commission_rate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.commission_rate IS NOT NULL THEN
    IF NEW.commission_rate IS DISTINCT FROM OLD.commission_rate THEN
      RAISE EXCEPTION 'COMMISSION_RATE_FIXED: tournament % was published at a commission of %, which cannot change',
        NEW.id, OLD.commission_rate
        USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'draft' THEN
    NEW.commission_rate := NULL;
    RETURN NEW;
  END IF;

  NEW.commission_rate := commission_rate_at(now());
  IF NEW.commission_rate IS NULL THEN
    RAISE EXCEPTION 'NO_COMMISSION_RATE: no commission rate is in effect, so tournament % cannot be published', NEW.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fix_commission_rate BEFORE INSERT OR UPDATE ON tournaments
  FOR EACH ROW EXECUTE FUNCTION fix_tournament_commission_rate();

-- =============================================
-- TOURNAMENT EDIT FREEZE (paid-registration stage)
-- Unchanged from 003_functions_triggers.sql but for commission_rate, which is
-- fixed from publish (fix_commission_rate above) and no longer listed here.
-- =============================================
CREATE OR REPLACE FUNCTION guard_tournament_paid_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_changed text[] := ARRAY[]::text[];
BEGIN
  -- What it costs and what can be won.
  IF NEW.entry_fees IS DISTINCT FROM OLD.entry_fees THEN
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
  -- When and where. A tournament that has to move after taking payment is a
  -- cancellation with refunds, not an edit.
  IF NEW.start_date IS DISTINCT FROM OLD.start_date THEN
    v_changed := array_append(v_changed, 'start_date');
  END IF;
  IF NEW.end_date IS DISTINCT FROM OLD.end_date THEN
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

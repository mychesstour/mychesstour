-- =============================================================================
-- Automatic payout top-ups (#915)
--
-- A tournament could have only one automatic payout that hadn't failed
-- (uniq_automatic_payout_per_tournament), so whatever was left after a paid one
-- could never be paid in the app: an admin paying part of the balance by hand,
-- or a registration that settled after the payout ("real money wins" in
-- settle_checkout_attempt). Organizer Agreement section 4 promises the organizer
-- their net revenue in full.
--
-- A tournament may now have any number of automatic payouts over time, but
-- never two in progress at once:
--
--   * uniq_automatic_payout_per_tournament covers only payouts in progress
--     (pending, processing), as uniq_live_early_payout_per_tournament does, and
--     queue_payout's ON CONFLICT names the same predicate, so a duplicate while
--     one is in progress is still a NULL rather than a second row;
--   * queue_payout returns NULL only while an automatic payout is in progress.
--     It still takes the tournament lock first, and available_payout_cents
--     already subtracts paid and in-flight payouts, so a top-up can only ever be
--     what is still owed;
--   * list_payable_tournaments no longer leaves out a tournament with a paid
--     automatic payout. Its existing filters (no payout in progress, at least
--     MIN_PAYOUT_CENTS available) stop a double payment and a tiny top-up, so
--     the next daily run pays any remainder of at least RM 10, and a fully paid
--     tournament is never listed;
--   * list_admin_payout_candidates does the same for the admin's manual list.
--
-- A failed attempt is still linked to the next payout queued (superseded_by):
-- the payout after a failure is its retry, whether or not an earlier one was
-- paid.
--
-- MIN_PAYOUT_CENTS (src/services/payouts/constants.ts) is the 1000 in
-- queue_payout and list_admin_payout_candidates: below it CHIP's fee is more
-- than the transfer.
-- =============================================================================

DROP INDEX uniq_automatic_payout_per_tournament;
CREATE UNIQUE INDEX uniq_automatic_payout_per_tournament
  ON payouts (tournament_id) WHERE kind = 'automatic' AND status IN ('pending', 'processing');

CREATE OR REPLACE FUNCTION queue_payout(
  p_tournament_id uuid,
  p_kind          payout_kind,
  p_amount_cents  integer,
  p_requested_by  uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_min_payout_cents CONSTANT integer := 1000;
  v_tournament tournaments;
  v_blocked    text;
  v_recipient  uuid;
  v_problem    text;
  v_bank_id    uuid;
  v_available  integer;
  v_amount     integer;
  v_id         uuid;
BEGIN
  IF p_kind <> 'automatic' THEN
    RAISE EXCEPTION 'PAYOUT_KIND_UNSUPPORTED: only automatic payouts are queued here'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  v_blocked := tournament_payout_block_reason(p_tournament_id);
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: %', v_blocked USING ERRCODE = 'P0001';
  END IF;

  IF v_tournament.organization_id IS NULL THEN
    RAISE EXCEPTION 'PAYOUT_BLOCKED: tournament has no organizing organization'
      USING ERRCODE = 'P0001';
  END IF;

  -- Checked before the amount: with an automatic payout in progress, "already
  -- queued" is the true answer, not "below the minimum". A paid one doesn't stop
  -- another: what is left is a top-up.
  IF EXISTS (
    SELECT 1 FROM payouts p
    WHERE p.tournament_id = p_tournament_id
      AND p.kind = 'automatic'
      AND p.status IN ('pending', 'processing')
  ) THEN
    RETURN NULL;
  END IF;

  v_recipient := CASE
    WHEN v_tournament.beneficiary_accepted_at IS NOT NULL
      THEN v_tournament.beneficiary_organization_id
    ELSE v_tournament.organization_id
  END;

  v_available := available_payout_cents(p_tournament_id);

  IF p_amount_cents > v_available THEN
    RAISE EXCEPTION 'PAYOUT_EXCEEDS_AVAILABLE: % cents requested, % cents is available',
      p_amount_cents, v_available
      USING ERRCODE = 'P0001';
  END IF;

  v_amount := COALESCE(p_amount_cents, v_available);

  IF v_amount < c_min_payout_cents THEN
    RAISE EXCEPTION 'PAYOUT_BELOW_MINIMUM: % cents is payable, the minimum is %',
      v_amount, c_min_payout_cents
      USING ERRCODE = 'P0001';
  END IF;

  v_problem := payout_recipient_problem(v_recipient);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'PAYOUT_RECIPIENT_INELIGIBLE: %', v_problem USING ERRCODE = 'P0001';
  END IF;

  SELECT b.id INTO v_bank_id
    FROM organization_bank_accounts b
    WHERE b.organization_id = v_recipient AND b.is_active AND b.status = 'verified';

  INSERT INTO payouts (
    tournament_id, organization_id, recipient_organization_id, bank_account_id,
    kind, amount_cents, approval, requested_by
  ) VALUES (
    p_tournament_id, v_tournament.organization_id, v_recipient, v_bank_id,
    'automatic', v_amount, 'approved', p_requested_by
  )
  ON CONFLICT (tournament_id) WHERE (kind = 'automatic' AND status IN ('pending', 'processing')) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE payouts
    SET superseded_by = v_id
    WHERE tournament_id = p_tournament_id
      AND kind = 'automatic'
      AND status = 'failed'
      AND superseded_by IS NULL;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION list_payable_tournaments(
  p_hold_days integer,
  p_min_cents integer,
  p_as_of     timestamptz DEFAULT now()
)
RETURNS TABLE (
  tournament_id             uuid,
  tournament_name           varchar(255),
  recipient_organization_id uuid,
  end_instant               timestamptz,
  available_cents           integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ended AS (
    SELECT t.id,
           t.name,
           tournament_end_instant(t.id) AS end_instant,
           CASE WHEN t.beneficiary_accepted_at IS NOT NULL
                THEN t.beneficiary_organization_id
                ELSE t.organization_id
           END AS recipient_id
    FROM tournaments t
    WHERE t.status = 'published'
      AND t.organization_id IS NOT NULL
  ),
  candidates AS (
    SELECT e.*, available_payout_cents(e.id) AS available
    FROM ended e
    WHERE e.end_instant + make_interval(days => p_hold_days) <= p_as_of
      AND tournament_payout_block_reason(e.id) IS NULL
      AND payout_recipient_problem(e.recipient_id) IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM payouts p
        WHERE p.tournament_id = e.id
          AND p.approval <> 'rejected'
          AND p.status IN ('pending', 'processing')
      )
  )
  SELECT c.id, c.name, c.recipient_id, c.end_instant, c.available
  FROM candidates c
  WHERE c.available >= p_min_cents
  ORDER BY c.end_instant, c.id;
$$;

CREATE OR REPLACE FUNCTION list_admin_payout_candidates()
RETURNS TABLE (
  tournament_id             uuid,
  tournament_name           varchar(255),
  end_date                  date,
  organizing_organization   varchar(255),
  recipient_organization_id uuid,
  recipient_organization    varchar(255),
  is_beneficiary            boolean,
  available_cents           integer,
  block_reason              text,
  recipient_problem         text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH candidates AS (
    SELECT t.*,
           available_payout_cents(t.id) AS available,
           CASE WHEN t.beneficiary_accepted_at IS NOT NULL
                THEN t.beneficiary_organization_id
                ELSE t.organization_id
           END AS recipient_id
    FROM tournaments t
    WHERE t.status = 'published'
      AND NOT EXISTS (
        SELECT 1 FROM payouts p
        WHERE p.tournament_id = t.id AND p.kind = 'automatic' AND p.status IN ('pending', 'processing')
      )
  )
  SELECT
    c.id,
    c.name,
    c.end_date,
    organizer.name,
    c.recipient_id,
    recipient.name,
    c.recipient_id IS DISTINCT FROM c.organization_id,
    c.available,
    tournament_payout_block_reason(c.id),
    payout_recipient_problem(c.recipient_id)
  FROM candidates c
  LEFT JOIN organizations organizer ON organizer.id = c.organization_id
  LEFT JOIN organizations recipient ON recipient.id = c.recipient_id
  WHERE c.available >= 1000
  ORDER BY c.end_date;
$$;

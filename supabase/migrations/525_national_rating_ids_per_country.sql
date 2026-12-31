-- =============================================================================
-- 525 — One national rating ID per country (#1247)
--
-- A player can belong to several national federations, each with its own id and
-- rating. The one id on players becomes a row per country in
-- player_national_rating_ids. A national-rated tournament uses the player's id
-- and rating of its venue's country.
--
-- MCF is one federation among others, so current_mcf_rating and the policy on
-- national_ratings get the general name. It's called a national rating id
-- throughout, because "national id" can be read as an identity card number.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- updated_at is when the id was last changed or verified. Of two players with
-- the same unverified id, the older row gets it (verify_national_rating_ids).
CREATE TABLE player_national_rating_ids (
  player_id          uuid NOT NULL,
  country            char(2) NOT NULL,
  national_rating_id integer NOT NULL,
  verified           boolean NOT NULL DEFAULT false,
  updated_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT player_national_rating_ids_pkey PRIMARY KEY (player_id, country),
  CONSTRAINT player_national_rating_ids_player_id_fkey FOREIGN KEY (player_id)
    REFERENCES players(id) ON DELETE CASCADE,
  CONSTRAINT chk_player_national_rating_ids_country_iso CHECK (country ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_player_national_rating_ids_national_rating_id_positive CHECK (national_rating_id > 0)
);

-- An id is unique in its country once verified: a mistyped number must not stop
-- its real owner from adding it (503).
CREATE UNIQUE INDEX uq_player_national_rating_ids_verified
  ON player_national_rating_ids (country, national_rating_id)
  WHERE verified;

-- Until now the player added first got the id, so their date is kept.
INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified, updated_at)
SELECT id, national_rating_country, national_rating_id, national_rating_verified, created_at
FROM players
WHERE national_rating_id IS NOT NULL;

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON player_national_rating_ids
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER audit_trail
  AFTER INSERT OR UPDATE OR DELETE ON player_national_rating_ids
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('player_id');

ALTER TABLE player_national_rating_ids ENABLE ROW LEVEL SECURITY;

-- Part of the public profile, so it follows players: hidden when the account is
-- soft-deleted. The subquery runs under the caller's own access.
CREATE POLICY "Viewers of a player can view their national rating ids"
ON player_national_rating_ids FOR SELECT
USING (EXISTS (SELECT 1 FROM players p WHERE p.id = player_national_rating_ids.player_id));

ALTER POLICY "Anyone can view MCF ratings" ON national_ratings
  RENAME TO "Anyone can view national ratings";

-- The account holder sees the history of their own account and player rows.
ALTER POLICY "Users can view own account audit logs" ON audit_logs
USING (
  (table_name = 'users' AND record_id = (SELECT auth.uid())::text)
  OR (table_name IN ('players', 'player_details', 'player_national_rating_ids')
      AND record_id = app_player_id()::text)
);

-- The latest rating of one national rating id, as a PostgREST computed relationship:
-- `player_national_rating_ids(..., current:current_national_rating(rating))`. An
-- unverified id has none: it may be listed, but as somebody else.
CREATE FUNCTION current_national_rating(player_national_rating_ids)
RETURNS SETOF national_ratings
LANGUAGE sql
STABLE
ROWS 1
SET search_path = public
AS $$
  SELECT r.*
  FROM national_ratings r
  WHERE $1.verified
    AND r.id = $1.national_rating_id
    AND r.country = $1.country
  ORDER BY r.month DESC
  LIMIT 1;
$$;

ALTER FUNCTION verify_national_ids(text, jsonb) RENAME TO verify_national_rating_ids;

-- Marks the given players' ids as verified and returns how many it marked.
-- p_claims: [{"player_id": "...", "id": 261200098}, ...], those whose name the
-- app has matched against the list. An id changed since then is left alone, and
-- so is one another player has verified. Of two players with the same id and a
-- matching name, the one who added it first gets it.
CREATE OR REPLACE FUNCTION verify_national_rating_ids(p_country text, p_claims jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_verified integer;
BEGIN
  UPDATE player_national_rating_ids n
  SET verified = true
  FROM (
    SELECT DISTINCT ON (c.id) f.player_id
    FROM jsonb_to_recordset(p_claims) AS c(player_id uuid, id integer)
    JOIN player_national_rating_ids f ON f.player_id = c.player_id AND f.country = p_country
    WHERE f.national_rating_id = c.id
      AND NOT f.verified
      AND EXISTS (
        SELECT 1 FROM national_players l WHERE l.id = c.id AND l.country = p_country
      )
      AND NOT EXISTS (
        SELECT 1 FROM player_national_rating_ids o
        WHERE o.national_rating_id = c.id AND o.country = p_country AND o.verified
      )
    ORDER BY c.id, f.updated_at, f.player_id
  ) due
  WHERE n.player_id = due.player_id AND n.country = p_country;
  GET DIAGNOSTICS v_verified = ROW_COUNT;

  RETURN v_verified;
END;
$$;

-- Starts a checkout: one attempt in one tournament, one payments line per
-- participant, holding their seats until due_at. p_items is a JSON array of
-- {player_id, entry_fee_id}, 1 to 10 participants. Each needs a complete
-- profile (PROFILE_INCOMPLETE, #1199).
--
-- Prices from tournament_entry_fees instead of trusting the route: each
-- participant's fee must be the tournament's and the participant must meet
-- its conditions (FEE_NOT_ELIGIBLE):
--   titled_players  the player's FIDE title is one of titles; an unverified
--                   FIDE id has none (#1193)
--   rating_based    the rating the tournament is rated on (FIDE list for its
--                   time control if is_fide_rated, else national if
--                   is_national_rated, else FIDE then national) is within
--                   min_rating..max_rating. The national rating is the one of
--                   the venue's country (525). An unrated player qualifies
--                   only for a tier with no min_rating
--   age_based       meets_age_rule (303) by the age_cutoff: min_age inclusive,
--                   max_age exclusive
--   nationality     the player's nationality is the fee's
--   oku             the player's OKU card is approved (oku_verified)
-- The price is amount_cents, minus early_bird_discount_cents before
-- early_bird_until, or plus late_fee_cents from late_from; fixed here.
-- Commission is the tournament's fixed terms (tournament_details).
--
-- A participant's still-pending attempt elsewhere is superseded: that
-- attempt fails, and its other participants' registrations are cancelled
-- (checkout_superseded). Returns the attempt, its total and due_at, the
-- superseded CHIP purchases (for the route to cancel) and the lines.
--
-- p_shown_total_cents is the total the payer was shown. A higher total now
-- (the early bird ended, or the late fee started, while the page was open)
-- raises PRICE_CHANGED, with the new total in DETAIL, and nothing is
-- written; a lower one goes through. NULL skips the check.
CREATE OR REPLACE FUNCTION start_checkout(
  p_payer_user_id     uuid,
  p_tournament_id     uuid,
  p_items             jsonb,
  p_shown_total_cents integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_items            constant integer := 10;
  v_item                 jsonb;
  v_player_id            uuid;
  v_fee_id               smallint;
  v_player_ids           uuid[] := ARRAY[]::uuid[];
  v_t                    tournaments;
  v_details              tournament_details;
  v_fee                  tournament_entry_fees;
  v_player               players;
  v_title                chess_title;
  v_rating               integer;
  v_age_ok               boolean;
  v_price                integer;
  v_amounts              record;
  v_reg                  registrations;
  v_superseded           uuid[];
  v_superseded_purchases jsonb;
  v_attempt_id           uuid;
  v_registration_id      uuid;
  v_payment_id           bigint;
  v_total                integer := 0;
  v_lines                jsonb := '[]'::jsonb;
  v_taken                integer;
  v_due_at               timestamptz := now() + checkout_hold_interval();
BEGIN
  IF p_payer_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_CART: a payer is required' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) = 0
     OR jsonb_array_length(p_items) > c_max_items THEN
    RAISE EXCEPTION 'INVALID_CART: between 1 and % participants are required', c_max_items
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    BEGIN
      v_player_id := (v_item ->> 'player_id')::uuid;
      v_fee_id    := (v_item ->> 'entry_fee_id')::smallint;
    EXCEPTION WHEN others THEN
      v_player_id := NULL;
    END;
    IF v_player_id IS NULL OR v_fee_id IS NULL THEN
      RAISE EXCEPTION 'INVALID_CART: every participant needs a player_id and an entry_fee_id'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_player_id = ANY (v_player_ids) THEN
      RAISE EXCEPTION 'INVALID_CART: participant % is in the cart twice', v_player_id
        USING ERRCODE = 'P0001';
    END IF;
    v_player_ids := v_player_ids || v_player_id;
  END LOOP;

  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  -- What the route checked before calling, checked again under the lock: a
  -- cancellation approved or registration closed in between commits first.
  IF v_t.status <> 'published' OR v_t.registration_deadline IS NULL
     OR now() >= COALESCE(v_t.registration_closed_at, v_t.registration_deadline) THEN
    RAISE EXCEPTION 'TOURNAMENT_NOT_OPEN: registration for tournament % is not open', p_tournament_id
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_details FROM tournament_details WHERE tournament_id = p_tournament_id;

  FOREACH v_player_id IN ARRAY v_player_ids LOOP
    PERFORM assert_participant_not_self_managed_minor(v_player_id);
    PERFORM assert_payer_acts_for(p_payer_user_id, v_player_id);
    PERFORM assert_participant_profile_complete(v_player_id);
  END LOOP;

  SELECT array_agg(DISTINCT p.checkout_attempt_id) INTO v_superseded
  FROM registrations r
  JOIN payments p          ON p.id = r.current_payment_id
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE r.tournament_id = p_tournament_id
    AND r.player_id = ANY (v_player_ids)
    AND a.status = 'pending';

  IF v_superseded IS NOT NULL THEN
    PERFORM 1 FROM checkout_attempts
    WHERE id = ANY (v_superseded)
    ORDER BY id
    FOR UPDATE;
  END IF;

  FOR v_reg IN
    SELECT * FROM registrations
    WHERE tournament_id = p_tournament_id
      AND player_id = ANY (v_player_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    IF v_reg.status = 'confirmed' THEN
      RAISE EXCEPTION 'ALREADY_REGISTERED: participant % is already registered for this tournament', v_reg.player_id
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  IF v_superseded IS NOT NULL THEN
    WITH failed AS (
      UPDATE checkout_attempts
      SET status = 'failed'
      WHERE id = ANY (v_superseded)
        AND status = 'pending'
      RETURNING chip_purchase_id
    )
    SELECT coalesce(jsonb_agg(chip_purchase_id) FILTER (WHERE chip_purchase_id IS NOT NULL), '[]'::jsonb)
    INTO v_superseded_purchases
    FROM failed;

    UPDATE registrations r
    SET status              = 'cancelled',
        cancelled_at        = now(),
        cancellation_reason = 'checkout_superseded'
    FROM payments p
    WHERE p.id = r.current_payment_id
      AND p.checkout_attempt_id = ANY (v_superseded)
      AND r.status = 'pending_payment'
      AND (r.player_id IS NULL OR NOT (r.player_id = ANY (v_player_ids)));
  END IF;

  INSERT INTO checkout_attempts (tournament_id, payer_user_id, total_gross_cents, due_at)
  VALUES (p_tournament_id, p_payer_user_id, 0, v_due_at)
  RETURNING id INTO v_attempt_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_player_id := (v_item ->> 'player_id')::uuid;
    v_fee_id    := (v_item ->> 'entry_fee_id')::smallint;

    SELECT * INTO v_fee
    FROM tournament_entry_fees
    WHERE tournament_id = p_tournament_id AND id = v_fee_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVALID_CART: % is not an entry fee of this tournament', v_fee_id
        USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_player FROM players WHERE id = v_player_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVALID_CART: player % not found', v_player_id USING ERRCODE = 'P0001';
    END IF;

    v_title := NULL;
    v_rating := NULL;
    IF v_fee.tier IN ('titled_players', 'rating_based') THEN
      SELECT fp.title INTO v_title FROM fide_players fp
      WHERE v_player.fide_rating_verified AND fp.id = v_player.fide_id;
      IF v_t.is_fide_rated OR NOT v_t.is_national_rated THEN
        SELECT CASE v_t.time_control_category
                 WHEN 'classical' THEN r.standard
                 WHEN 'rapid'     THEN r.rapid
                 WHEN 'blitz'     THEN r.blitz
               END
        INTO v_rating
        FROM current_fide_rating(v_player) r;
      END IF;
      IF v_rating IS NULL AND NOT v_t.is_fide_rated THEN
        SELECT r.rating INTO v_rating
        FROM player_national_rating_ids n, current_national_rating(n) r
        WHERE n.player_id = v_player_id AND n.country = v_t.venue_country;
      END IF;
    END IF;

    IF v_fee.tier = 'age_based' THEN
      SELECT meets_age_rule(d.date_of_birth, v_t.age_cutoff, v_t.start_date, v_fee.min_age, v_fee.max_age)
      INTO v_age_ok
      FROM player_details d
      WHERE d.player_id = v_player_id;
    END IF;

    IF (v_fee.tier = 'titled_players' AND (v_title IS NULL OR NOT (v_title = ANY (v_fee.titles))))
       OR (v_fee.tier = 'rating_based'
           AND ((v_rating IS NULL AND v_fee.min_rating IS NOT NULL)
                OR v_rating < v_fee.min_rating
                OR v_rating > v_fee.max_rating))
       OR (v_fee.tier = 'age_based'
           AND v_age_ok IS NOT TRUE)
       OR (v_fee.tier = 'nationality' AND v_player.nationality IS DISTINCT FROM v_fee.nationality)
       OR (v_fee.tier = 'oku' AND NOT oku_verified(v_player)) THEN
      RAISE EXCEPTION 'FEE_NOT_ELIGIBLE: participant % does not qualify for entry fee %', v_player_id, v_fee_id
        USING ERRCODE = 'P0001';
    END IF;

    v_price := v_fee.amount_cents
      - CASE WHEN now() < v_fee.early_bird_until THEN v_fee.early_bird_discount_cents ELSE 0 END
      + CASE WHEN now() >= v_fee.late_from THEN v_fee.late_fee_cents ELSE 0 END;

    SELECT * INTO v_amounts
    FROM compute_registration_amounts(v_price, v_details.commission_rate, v_details.commission_min_cents);

    SELECT id INTO v_registration_id
    FROM registrations
    WHERE tournament_id = p_tournament_id
      AND player_id = v_player_id;

    IF v_registration_id IS NULL THEN
      INSERT INTO registrations (player_id, tournament_id, entry_fee_id, status)
      VALUES (v_player_id, p_tournament_id, v_fee_id, 'pending_payment')
      RETURNING id INTO v_registration_id;
    ELSE
      UPDATE registrations
      SET entry_fee_id        = v_fee_id,
          status              = 'pending_payment',
          cancelled_at        = NULL,
          cancellation_reason = NULL
      WHERE id = v_registration_id;
    END IF;

    INSERT INTO payments (
      checkout_attempt_id, registration_id, tournament_id, entry_fee_id,
      gross_amount_cents, platform_fee_cents, net_amount_cents
    ) VALUES (
      v_attempt_id, v_registration_id, p_tournament_id, v_fee_id,
      v_amounts.gross_amount_cents, v_amounts.platform_fee_cents, v_amounts.net_amount_cents
    )
    RETURNING id INTO v_payment_id;

    UPDATE registrations SET current_payment_id = v_payment_id WHERE id = v_registration_id;

    v_total := v_total + v_amounts.gross_amount_cents;
    v_lines := v_lines || jsonb_build_object(
      'player_id', v_player_id,
      'registration_id', v_registration_id,
      'entry_fee_id', v_fee_id,
      'gross_amount_cents', v_amounts.gross_amount_cents
    );
  END LOOP;

  v_taken := count_taken_seats(p_tournament_id);
  IF v_taken > v_t.max_participants THEN
    RAISE EXCEPTION 'Tournament is full (% / % participants)', v_taken, v_t.max_participants
      USING ERRCODE = 'P0001';
  END IF;

  IF v_total > p_shown_total_cents THEN
    RAISE EXCEPTION 'PRICE_CHANGED: the total is now % sen, the payer was shown %', v_total, p_shown_total_cents
      USING ERRCODE = 'P0001', DETAIL = v_total::text;
  END IF;

  UPDATE checkout_attempts SET total_gross_cents = v_total WHERE id = v_attempt_id;

  RETURN jsonb_build_object(
    'checkout_attempt_id', v_attempt_id,
    'total_gross_cents', v_total,
    'due_at', v_due_at,
    'superseded_purchase_ids', coalesce(v_superseded_purchases, '[]'::jsonb),
    'items', v_lines
  );
END;
$$;

-- As in 523 (#1258), and a player's national rating ids go with the account.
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
     OR (a.table_name IN ('players', 'player_details', 'player_national_rating_ids', 'oku_verifications')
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

-- As in 524 (#1038, #1260), and the old record takes the newer one's id for each
-- country it has none for.
CREATE OR REPLACE FUNCTION approve_profile_claim(
  p_request_id         uuid,
  p_admin_id           uuid,
  p_oku_document_path  text DEFAULT NULL,
  p_avatar_path        text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_request  profile_claim_requests;
  v_old      players;
  v_new      players;
  v_card     oku_verifications;
  v_terms    terms_acceptances[];
  v_consents sensitive_data_consents[];
  v_national player_national_rating_ids[];
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.profile_claim.review');

  SELECT * INTO v_request
  FROM profile_claim_requests
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_NOT_FOUND: no profile claim with that id'
      USING ERRCODE = 'P0002';
  END IF;
  IF v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'CLAIM_REVIEWED: this claim was already %', v_request.status
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM users
  WHERE id = v_request.user_id AND deleted_at IS NULL
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: the claimant''s account is closed'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM players
  WHERE id = v_request.player_id OR user_id = v_request.user_id
  ORDER BY id
  FOR UPDATE;
  SELECT * INTO v_old FROM players WHERE id = v_request.player_id;
  SELECT * INTO v_new FROM players WHERE user_id = v_request.user_id;

  IF v_old.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: the profile already has an account'
      USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM guardianships
    WHERE dependent_player_id = v_old.id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'CLAIM_NOT_ALLOWED: somebody acts for this player'
      USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM registrations a
    JOIN registrations b ON b.tournament_id = a.tournament_id
    WHERE a.player_id = v_old.id AND b.player_id = v_new.id
  ) THEN
    RAISE EXCEPTION 'CLAIM_SAME_TOURNAMENT: both profiles have an entry in the same tournament'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_card FROM oku_verifications WHERE player_id = v_new.id FOR UPDATE;
  IF v_card.document_path IS DISTINCT FROM p_oku_document_path
     OR v_new.avatar_path IS DISTINCT FROM p_avatar_path THEN
    RAISE EXCEPTION 'CLAIM_FILES_CHANGED: the claimant changed a file during the approval'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE registrations SET player_id = v_old.id WHERE player_id = v_new.id;
  UPDATE tournament_prizes SET winner = v_old.id WHERE winner = v_new.id;

  -- A person who once added themselves as their own dependent would now act for
  -- themselves, and a former guardian of the old record may be the claimant's
  -- helper today: one row per pair, and the helper's is the current one.
  DELETE FROM guardianships g
  WHERE g.dependent_player_id = v_old.id
    AND (g.guardian_user_id = v_request.user_id
         OR g.guardian_user_id IN (SELECT h.guardian_user_id FROM guardianships h
                                    WHERE h.dependent_player_id = v_new.id));
  UPDATE guardianships SET dependent_player_id = v_old.id
  WHERE dependent_player_id = v_new.id;

  -- Rows of these two are never edited, so they are written again for the old
  -- record, with their own dates.
  SELECT array_agg(t ORDER BY t.id) INTO v_terms
  FROM terms_acceptances t WHERE t.on_behalf = v_new.id;
  SELECT array_agg(c ORDER BY c.id) INTO v_consents
  FROM sensitive_data_consents c WHERE c.player_id = v_new.id;

  SELECT array_agg(n) INTO v_national
  FROM player_national_rating_ids n WHERE n.player_id = v_new.id;

  DELETE FROM players WHERE id = v_new.id;

  UPDATE player_details SET contact_email = NULL
  WHERE player_id = v_old.id AND contact_email IS NOT NULL;

  UPDATE players
     SET user_id     = v_request.user_id,
         gender      = coalesce(v_old.gender, v_new.gender),
         nationality = coalesce(v_old.nationality, v_new.nationality),
         mct_id      = coalesce(v_old.mct_id, v_new.mct_id),
         avatar_path = coalesce(
           replace(v_new.avatar_path, v_new.id::text, v_old.id::text),
           v_old.avatar_path)
   WHERE id = v_old.id;
  IF v_old.fide_id IS NULL AND v_new.fide_id IS NOT NULL THEN
    UPDATE players
       SET fide_id = v_new.fide_id, fide_rating_verified = v_new.fide_rating_verified
     WHERE id = v_old.id;
  END IF;
  INSERT INTO player_national_rating_ids (player_id, country, national_rating_id, verified, updated_at)
  SELECT v_old.id, n.country, n.national_rating_id, n.verified, n.updated_at
  FROM unnest(v_national) n
  ON CONFLICT (player_id, country) DO NOTHING;


  INSERT INTO terms_acceptances (version, accepted_by, accepted_at, on_behalf, on_behalf_basis)
  SELECT t.version, t.accepted_by, t.accepted_at, v_old.id, t.on_behalf_basis
  FROM unnest(v_terms) t
  ON CONFLICT DO NOTHING;

  -- The player's own consent replaces one their guardian gave.
  UPDATE sensitive_data_consents c
     SET withdrawn_at = now(), withdrawn_by = v_request.user_id
   WHERE c.player_id = v_old.id
     AND c.withdrawn_at IS NULL
     AND EXISTS (SELECT 1 FROM unnest(v_consents) n
                  WHERE n.category = c.category AND n.withdrawn_at IS NULL);
  INSERT INTO sensitive_data_consents (
    player_id, category, version, granted_by, on_behalf_basis, created_at,
    withdrawn_at, withdrawn_by, withdrawn_on_behalf_basis
  )
  SELECT v_old.id, n.category, n.version, n.granted_by, n.on_behalf_basis, n.created_at,
         n.withdrawn_at, n.withdrawn_by, n.withdrawn_on_behalf_basis
  FROM unnest(v_consents) n
  ORDER BY n.id;

  IF v_card.player_id IS NOT NULL THEN
    DELETE FROM oku_verifications WHERE player_id = v_old.id;
    INSERT INTO oku_verifications (
      player_id, status, document_path, submitted_by, submitted_at,
      reviewed_by, reviewed_at, review_note
    ) VALUES (
      v_old.id, v_card.status,
      replace(v_card.document_path, v_new.id::text, v_old.id::text),
      v_card.submitted_by, v_card.submitted_at,
      v_card.reviewed_by, v_card.reviewed_at, v_card.review_note
    );
  END IF;

  UPDATE profile_claim_requests
     SET status = 'approved', reviewed_by = p_admin_id, reviewed_at = now()
   WHERE id = v_request.id;

  RETURN v_new.id;
END;
$$;

DROP FUNCTION current_mcf_rating(players);

ALTER TABLE players
  DROP COLUMN national_rating_id,
  DROP COLUMN national_rating_country,
  DROP COLUMN national_rating_verified;

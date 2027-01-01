-- =============================================================================
-- tournament_entry_fees: functions (#1104)
-- replace_tournament_entry_fees reads registrations (#1110) when it runs.
-- =============================================================================

-- The only writer of a tournament's entry fees: replaces the whole set
-- with p_fees, a JSON array of fee objects
--   {tier, amount_cents, titles, min_rating, max_rating, min_age, max_age,
--    nationality, early_bird_until, early_bird_discount_cents, late_from, late_fee_cents}
-- numbered 1, 2, 3, … in the order given. Every rule on a single fee is a
-- CHECK, so a bad fee fails the insert with its constraint's name; the rules
-- against the tournament (a standard fee once published, an age cutoff for
-- an age_based fee, the early-bird and late periods) are checked at commit.
-- Refuses with:
--   FORBIDDEN (42501)          p_user_id lacks tournament.update
--   (P0002)                    no such tournament
--   ENTRY_FEES_FROZEN (P0001)  the tournament has a registration: from then on
--                              fees don't change (a reschedule shifts their
--                              periods itself)
--   INVALID_ENTRY_FEES (22023) p_fees isn't a JSON array
CREATE FUNCTION replace_tournament_entry_fees(
  p_tournament_id uuid,
  p_user_id       uuid,
  p_fees          jsonb
)
RETURNS SETOF tournament_entry_fees
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
BEGIN
  SELECT organization_id INTO v_org_id
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_org_id, 'tournament.update');

  IF p_fees IS NULL OR jsonb_typeof(p_fees) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_ENTRY_FEES: fees must be a JSON array' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM registrations WHERE tournament_id = p_tournament_id) THEN
    RAISE EXCEPTION 'ENTRY_FEES_FROZEN: tournament % has registrations; its entry fees can no longer change', p_tournament_id
      USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM tournament_entry_fees WHERE tournament_id = p_tournament_id;

  RETURN QUERY
  INSERT INTO tournament_entry_fees (
    id, tournament_id, tier, amount_cents, titles, min_rating, max_rating, min_age, max_age,
    nationality, early_bird_until, early_bird_discount_cents, late_from, late_fee_cents
  )
  SELECT
    f.n::smallint,
    p_tournament_id,
    (f.fee ->> 'tier')::entry_fee_tier,
    (f.fee ->> 'amount_cents')::integer,
    CASE WHEN jsonb_typeof(f.fee -> 'titles') = 'array'
         THEN ARRAY(SELECT jsonb_array_elements_text(f.fee -> 'titles'))::chess_title[] END,
    (f.fee ->> 'min_rating')::smallint,
    (f.fee ->> 'max_rating')::smallint,
    (f.fee ->> 'min_age')::smallint,
    (f.fee ->> 'max_age')::smallint,
    f.fee ->> 'nationality',
    (f.fee ->> 'early_bird_until')::timestamptz,
    (f.fee ->> 'early_bird_discount_cents')::integer,
    (f.fee ->> 'late_from')::timestamptz,
    (f.fee ->> 'late_fee_cents')::integer
  FROM jsonb_array_elements(p_fees) WITH ORDINALITY AS f(fee, n)
  ORDER BY f.n
  RETURNING *;
END;
$$;

REVOKE EXECUTE ON FUNCTION replace_tournament_entry_fees(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION replace_tournament_entry_fees(uuid, uuid, jsonb) TO service_role;

-- The edit route's save when the fees, schedule or prizes change: the
-- tournament's columns and those in one transaction, so either everything is saved or nothing is, and
-- the rules comparing them (an age_based fee needs an age_cutoff) see only
-- the end result. p_columns holds the columns to change, in the tournaments
-- table's names; only those are in the UPDATE, so triggers on UPDATE OF a
-- column fire as they do for a plain update. p_fees is
-- replace_tournament_entry_fees' array, p_schedule replace_tournament_schedule's
-- (#1105) and p_prizes replace_tournament_prizes' (#1107), both resolved when
-- this runs; NULL leaves them alone, though a new start_date still moves the
-- schedule with it.
-- Refuses with:
--   FORBIDDEN (42501)                  p_user_id lacks tournament.update
--   (P0002)                            no such tournament
--   INVALID_TOURNAMENT_COLUMNS (22023) p_columns isn't a JSON object, or names
--                                      a column an edit can't change
--   ENTRY_FEE_PERIODS (23514)          a published tournament's late price
--                                      would start in the past, over 72 hours
--                                      before the deadline, and isn't one that
--                                      has started already
--   and whatever the update or the replace functions refuse with
CREATE FUNCTION update_tournament(
  p_tournament_id uuid,
  p_user_id       uuid,
  p_columns       jsonb,
  p_fees          jsonb DEFAULT NULL,
  p_schedule      jsonb DEFAULT NULL,
  p_prizes        jsonb DEFAULT NULL
)
RETURNS SETOF tournaments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_editable constant text[] := ARRAY[
    'name', 'description', 'venue_name', 'venue_city', 'venue_state', 'venue_country', 'timezone',
    'start_date', 'end_date', 'registration_deadline', 'registration_closed_at',
    'format', 'rounds', 'time_control_category', 'base_minutes', 'increment_seconds', 'delay_seconds',
    'is_fide_rated', 'is_national_rated',
    'max_rating', 'min_age', 'max_age', 'age_cutoff', 'nationality', 'gender', 'max_participants'
  ];
  v_org_id  uuid;
  v_unknown text;
  v_columns text;
BEGIN
  SELECT organization_id INTO v_org_id
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_org_id, 'tournament.update');

  IF p_columns IS NULL OR jsonb_typeof(p_columns) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_TOURNAMENT_COLUMNS: columns must be a JSON object' USING ERRCODE = '22023';
  END IF;
  SELECT string_agg(k, ', ' ORDER BY k) FILTER (WHERE k <> ALL (c_editable)),
         string_agg(quote_ident(k), ', ' ORDER BY k)
  INTO v_unknown, v_columns
  FROM jsonb_object_keys(p_columns) AS k;
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'INVALID_TOURNAMENT_COLUMNS: % cannot be changed by an edit', v_unknown
      USING ERRCODE = '22023';
  END IF;

  -- A late price that has started stays on when the deadline moves, but no
  -- other may start over 72 hours before it: the periods check at commit
  -- can't tell them apart.
  IF jsonb_typeof(p_fees) = 'array' AND EXISTS (
    SELECT 1
    FROM tournaments t
    CROSS JOIN LATERAL jsonb_array_elements(p_fees) AS f(fee)
    WHERE t.id = p_tournament_id
      AND t.status = 'published'
      AND (f.fee ->> 'late_from')::timestamptz <= now()
      AND NOT EXISTS (
        SELECT 1 FROM tournament_entry_fees old
        WHERE old.tournament_id = t.id AND old.late_from = (f.fee ->> 'late_from')::timestamptz
      )
      AND (f.fee ->> 'late_from')::timestamptz
          < COALESCE((p_columns ->> 'registration_deadline')::timestamptz, t.registration_deadline) - interval '72 hours'
  ) THEN
    RAISE EXCEPTION 'ENTRY_FEE_PERIODS: the late price of tournament % must start 24 to 72 hours before the registration deadline', p_tournament_id
      USING ERRCODE = '23514';
  END IF;

  -- The old fees go first, so no check on the update compares the new values
  -- with fees that are about to be replaced.
  IF p_fees IS NOT NULL THEN
    PERFORM replace_tournament_entry_fees(p_tournament_id, p_user_id, '[]'::jsonb);
  END IF;

  IF v_columns IS NOT NULL THEN
    EXECUTE format(
      'UPDATE tournaments SET (%1$s) = (SELECT %1$s FROM jsonb_populate_record(NULL::tournaments, $1)) WHERE id = $2',
      v_columns
    ) USING p_columns, p_tournament_id;
  END IF;

  IF p_fees IS NOT NULL THEN
    PERFORM replace_tournament_entry_fees(p_tournament_id, p_user_id, p_fees);
  END IF;
  IF p_schedule IS NOT NULL THEN
    PERFORM replace_tournament_schedule(p_tournament_id, p_user_id, p_schedule);
  END IF;
  IF p_prizes IS NOT NULL THEN
    PERFORM replace_tournament_prizes(p_tournament_id, p_user_id, p_prizes);
  END IF;

  RETURN QUERY SELECT * FROM tournaments WHERE id = p_tournament_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION update_tournament(uuid, uuid, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION update_tournament(uuid, uuid, jsonb, jsonb, jsonb, jsonb) TO service_role;

-- At commit, for a tournament a statement touched (through its fees or the
-- watched tournaments columns):
--   'standard'    a tournament that isn't a draft has a standard fee
--                 (trg_tournament_entry_fees_standard);
--   'age_cutoff'  a tournament with an age_based fee has an age_cutoff
--                 (trg_tournament_entry_fees_age_cutoff).
CREATE FUNCTION check_tournament_entry_fees()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row jsonb := to_jsonb(COALESCE(NEW, OLD));
  v_id  uuid  := (v_row ->> CASE WHEN TG_TABLE_NAME = 'tournaments' THEN 'id' ELSE 'tournament_id' END)::uuid;
  v_t   tournaments;
BEGIN
  SELECT * INTO v_t FROM tournaments WHERE id = v_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF TG_ARGV[0] = 'standard'
     AND v_t.status <> 'draft'
     AND NOT EXISTS (SELECT 1 FROM tournament_entry_fees
                     WHERE tournament_id = v_id AND tier = 'standard') THEN
    RAISE EXCEPTION 'STANDARD_FEE_REQUIRED: tournament % is % without a standard entry fee', v_id, v_t.status
      USING ERRCODE = '23514';
  END IF;

  IF TG_ARGV[0] = 'age_cutoff'
     AND v_t.age_cutoff IS NULL
     AND EXISTS (SELECT 1 FROM tournament_entry_fees
                 WHERE tournament_id = v_id AND tier = 'age_based') THEN
    RAISE EXCEPTION 'AGE_CUTOFF_REQUIRED: tournament % has an age_based fee but no age_cutoff', v_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_tournament_entry_fees() FROM PUBLIC, anon, authenticated;

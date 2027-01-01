-- =============================================================================
-- tournament_prizes: functions (#1107)
-- record_tournament_winner reads tournament_cancellation_requests and
-- registrations, which come later; PL/pgSQL resolves them when it runs.
-- =============================================================================

-- The first day a tournament's winners can no longer be corrected: results
-- are final from the 3rd day after the last day of play (was + 31).
CREATE FUNCTION results_final_on(p_end_date date)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT p_end_date + 3;
$$;

-- Whether a tournament declares at least one prize (was a read of the
-- tournaments.prizes jsonb; now takes the tournament).
CREATE FUNCTION declares_prizes(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM tournament_prizes WHERE tournament_id = p_tournament_id);
$$;

-- The only write path for a tournament's prize set: replaces every category
-- and prize with p_categories, a JSON array in display order of
--   {name, is_oku, prizes: [{placement, cash_cents, items, description}, …]}
-- (a special prize is a category with one prize and no placement; is_oku marks
-- one for OKU players, false when left out, #1180). Every
-- rule on a single row is a CHECK or unique index, so a bad prize fails with
-- its constraint's name.
-- Refuses with:
--   FORBIDDEN (42501)          p_user_id lacks tournament.update
--   (P0002)                    no such tournament
--   PRIZES_FROZEN (P0001)      a prize already has a winner
--   PRIZES_REDUCED (P0001)     a player has paid, and a prize already there
--                              would lose out. From the first payment every
--                              prize keeps its category (and that its is_oku)
--                              and placement, at
--                              least its cash, its items and its description;
--                              new prizes, more cash and more items are fine
--   INVALID_PRIZES (22023)     p_categories isn't a JSON array of objects
--                              with a prizes array, or a category has no
--                              prizes
CREATE FUNCTION replace_tournament_prizes(
  p_tournament_id uuid,
  p_user_id       uuid,
  p_categories    jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id   uuid;
  v_category jsonb;
  v_n        integer;
  v_cat_id   uuid;
  v_count    integer := 0;
BEGIN
  SELECT organization_id INTO v_org_id
  FROM tournaments
  WHERE id = p_tournament_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_user_id, v_org_id, 'tournament.update');

  IF p_categories IS NULL OR jsonb_typeof(p_categories) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PRIZES: categories must be a JSON array' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM tournament_prizes
             WHERE tournament_id = p_tournament_id AND winner IS NOT NULL) THEN
    RAISE EXCEPTION 'PRIZES_FROZEN: tournament % has recorded winners; its prizes can no longer change', p_tournament_id
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM payments p
    JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
    WHERE p.tournament_id = p_tournament_id AND a.status = 'paid'
  ) AND EXISTS (
    SELECT 1
    FROM tournament_prizes old
    JOIN tournament_prize_categories c ON c.id = old.category_id
    WHERE old.tournament_id = p_tournament_id
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_categories) AS nc
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(nc -> 'prizes') = 'array' THEN nc -> 'prizes' ELSE '[]' END) AS np
        WHERE lower(btrim(nc ->> 'name')) = lower(btrim(c.name))
          AND COALESCE((nc ->> 'is_oku')::boolean, false) = c.is_oku
          AND (np ->> 'placement')::smallint IS NOT DISTINCT FROM old.placement
          AND COALESCE((np ->> 'cash_cents')::integer, 0) >= COALESCE(old.cash_cents, 0)
          AND COALESCE(np -> 'items', '[]') @> to_jsonb(old.items)
          AND (old.description IS NULL
               OR position(old.description IN COALESCE(np ->> 'description', '')) > 0)
      )
  ) THEN
    RAISE EXCEPTION 'PRIZES_REDUCED: a player has paid for tournament %, so its prizes can only be added to', p_tournament_id
      USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM tournament_prize_categories WHERE tournament_id = p_tournament_id;

  FOR v_category, v_n IN
    SELECT c, n FROM jsonb_array_elements(p_categories) WITH ORDINALITY AS t(c, n)
  LOOP
    IF jsonb_typeof(v_category -> 'prizes') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'INVALID_PRIZES: category % has no prizes array', v_n USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(v_category -> 'prizes') = 0 THEN
      RAISE EXCEPTION 'INVALID_PRIZES: category % has no prizes', v_n USING ERRCODE = '22023';
    END IF;

    INSERT INTO tournament_prize_categories (tournament_id, name, sort_order, is_oku)
    VALUES (p_tournament_id, v_category ->> 'name', (v_n - 1)::smallint,
            COALESCE((v_category ->> 'is_oku')::boolean, false))
    RETURNING id INTO v_cat_id;

    INSERT INTO tournament_prizes (tournament_id, category_id, placement, cash_cents, items, description)
    SELECT p_tournament_id,
           v_cat_id,
           (p ->> 'placement')::smallint,
           (p ->> 'cash_cents')::integer,
           CASE WHEN jsonb_typeof(p -> 'items') = 'array'
                THEN ARRAY(SELECT jsonb_array_elements_text(p -> 'items'))::prize_item[]
                ELSE '{}' END,
           p ->> 'description'
    FROM jsonb_array_elements(v_category -> 'prizes') AS p;
    v_count := v_count + jsonb_array_length(v_category -> 'prizes');
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION replace_tournament_prizes(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION replace_tournament_prizes(uuid, uuid, jsonb) TO service_role;

-- An organizer records the winner of a prize (#831), from the tournament's
-- last day of play until results_final_on (venue date). The winner must hold
-- a confirmed registration whose fee wasn't charged back
-- (charged_back_registrations, 0150). Takes the tournament row lock, so it is ordered
-- against a prize edit or a cancellation. Returns the prize id.
-- Refusals are P0001 'TOURNAMENT_WINNER_NOT_ALLOWED: <code>'; a missing
-- tournament or prize is P0002; a prize that already has a winner, or a
-- player who already won a prize here (#901), is 23505.
-- An OKU prize takes only a player whose card is approved now: the code is
-- winner_not_oku (#1180).
CREATE FUNCTION record_tournament_winner(
  p_tournament_id uuid,
  p_prize_id      uuid,
  p_player_id     uuid,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_today      date;
  v_winner     uuid;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_entered_by, v_tournament.organization_id, 'winner.update');

  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;

  v_today := (now() AT TIME ZONE v_tournament.timezone)::date;
  IF v_today < v_tournament.end_date THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF v_today >= results_final_on(v_tournament.end_date) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' USING ERRCODE = 'P0001';
  END IF;

  SELECT winner INTO v_winner
  FROM tournament_prizes
  WHERE id = p_prize_id AND tournament_id = p_tournament_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prize % not found in tournament %', p_prize_id, p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF v_winner IS NOT NULL THEN
    RAISE EXCEPTION 'prize % already has a winner', p_prize_id USING ERRCODE = '23505';
  END IF;

  IF p_player_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.player_id = p_player_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM charged_back_registrations(ARRAY[p_tournament_id]) c
    JOIN registrations r ON r.id = c.registration_id
    WHERE r.player_id = p_player_id
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: winner_charged_back' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM tournament_prizes z
    JOIN tournament_prize_categories c ON c.id = z.category_id
    WHERE z.id = p_prize_id AND c.is_oku
  ) AND NOT EXISTS (
    SELECT 1 FROM oku_verifications o
    WHERE o.player_id = p_player_id AND o.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_oku' USING ERRCODE = 'P0001';
  END IF;

  UPDATE tournament_prizes
  SET winner            = p_player_id,
      winner_entered_by = p_entered_by,
      winner_entered_at = now()
  WHERE id = p_prize_id;

  RETURN p_prize_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION record_tournament_winner(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_tournament_winner(uuid, uuid, uuid, uuid) TO service_role;

-- Takes a recorded winner back so the right player can be entered. P0002
-- when the prize isn't this tournament's or has no winner; P0001
-- 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' once the results are final.
CREATE FUNCTION remove_tournament_winner(
  p_tournament_id uuid,
  p_prize_id      uuid,
  p_removed_by    uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_removed_by, v_tournament.organization_id, 'winner.update');

  IF NOT EXISTS (
    SELECT 1 FROM tournament_prizes
    WHERE id = p_prize_id AND tournament_id = p_tournament_id AND winner IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'no recorded winner for prize % in tournament %', p_prize_id, p_tournament_id
      USING ERRCODE = 'P0002';
  END IF;

  IF (now() AT TIME ZONE v_tournament.timezone)::date >= results_final_on(v_tournament.end_date) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' USING ERRCODE = 'P0001';
  END IF;

  UPDATE tournament_prizes
  SET winner            = NULL,
      winner_entered_by = NULL,
      winner_entered_at = NULL
  WHERE id = p_prize_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION remove_tournament_winner(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION remove_tournament_winner(uuid, uuid, uuid) TO service_role;

-- Clears who entered a winner when the winner goes. Deleting a player sets
-- only winner to NULL (its foreign key), which
-- chk_tournament_prizes_winner_entered_by would refuse, and with it the whole
-- account deletion. winner_entered_at stays, so a prize whose winner was
-- deleted can be told from one that never had a winner (#1050).
CREATE FUNCTION clear_prize_winner_entered_by()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.winner_entered_by := NULL;
  RETURN NEW;
END;
$$;

-- The winners a published tournament shows, leaving out players whose account
-- is deleted, whom the players policies hide too. The winner of an OKU prize is
-- left out unless their current health consent covers being named: not
-- withdrawn, and given to the wording that says so. That wording is
-- OKU_PRIZE_CONSENT_SINCE in legal.ts (legal.test.ts checks that they match).
-- Versions are ISO dates, so they compare as text.
--
-- A prize whose winner was deleted, or is being deleted, comes back without a
-- player, so the page can say so instead of leaving the prize out.
-- winner_entered_at stays when the player goes, which tells it from a prize
-- nobody won. It names nobody, so an OKU prize is no exception.
CREATE FUNCTION public_tournament_winners(p_tournament_id uuid)
RETURNS TABLE (prize_id uuid, player_id uuid, first_name varchar, last_name varchar)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT z.id, p.id, p.first_name, p.last_name
  FROM tournament_prizes z
  JOIN tournament_prize_categories c ON c.id = z.category_id
  JOIN tournaments t ON t.id = z.tournament_id
  LEFT JOIN players p ON p.id = z.winner AND NOT player_account_is_deleted(p.id)
  WHERE z.tournament_id = p_tournament_id
    AND z.winner_entered_at IS NOT NULL
    AND t.status = 'published'
    AND (p.id IS NULL OR NOT c.is_oku OR COALESCE((
      SELECT s.withdrawn_at IS NULL AND s.version >= '2026-12-29'
      FROM sensitive_data_consents s
      WHERE s.player_id = p.id AND s.category = 'health'
      ORDER BY s.id DESC
      LIMIT 1
    ), false));
$$;

REVOKE EXECUTE ON FUNCTION public_tournament_winners(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_tournament_winners(uuid) TO anon, authenticated, service_role;

-- =============================================================================
-- OKU status is private, and OKU prizes are marked as such (#1180)
--
-- Approved OKU status is health data, so only the player, whoever acts for
-- them, platform admins and the organizers of tournaments they enter see it.
-- The exception is the winner of an OKU prize, who is named like any other
-- winner while their consent covers it.
-- =============================================================================

SET LOCAL lock_timeout = '10s';

-- Whether the category is for OKU players. The organizer says so; the name
-- doesn't decide it.
ALTER TABLE tournament_prize_categories
  ADD COLUMN is_oku boolean NOT NULL DEFAULT false;

-- Whether a player's card is approved, as a PostgREST computed field on
-- players. A client gets the answer only about players they may act for, and
-- false about anyone else: no error, so a query that also reads public columns
-- still works. The role setting is the one the request came in with; being
-- SECURITY DEFINER changes current_user, not that. Functions the server calls
-- run as service_role and get the real answer.
CREATE OR REPLACE FUNCTION oku_verified(players)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (current_setting('role') NOT IN ('anon', 'authenticated') OR can_act_for($1.id))
     AND EXISTS (
       SELECT 1
       FROM oku_verifications
       WHERE player_id = $1.id
         AND status = 'approved'
     );
$$;

REVOKE EXECUTE ON FUNCTION oku_verified(players) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION oku_verified(players) TO anon, authenticated, service_role;

-- As in 353, and each category may carry is_oku (default false). Once a
-- player has paid, a category already there keeps its is_oku
-- (PRIZES_REDUCED).
CREATE OR REPLACE FUNCTION replace_tournament_prizes(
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

-- As in 353, and an OKU prize takes only a player whose card is approved now:
-- 'TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_oku'.
CREATE OR REPLACE FUNCTION record_tournament_winner(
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

-- Who won is no longer readable from the table, where the row would name the
-- winner of an OKU prize whatever their consent says. Clients read
-- public_tournament_winners; the organizer's pages read as the service role.
REVOKE SELECT ON tournament_prizes FROM anon, authenticated;
GRANT SELECT (id, tournament_id, category_id, placement, cash_cents, items, description)
  ON tournament_prizes TO anon, authenticated;

-- The winners a published tournament shows, leaving out players whose account
-- is deleted, whom the players policies hide too. The winner of an OKU prize is
-- left out unless their current health consent covers being named: not
-- withdrawn, and given to the wording that says so. That wording is
-- OKU_PRIZE_CONSENT_SINCE in legal.ts (legal.test.ts checks that they match).
-- Versions are ISO dates, so they compare as text.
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
  JOIN players p ON p.id = z.winner
  WHERE z.tournament_id = p_tournament_id
    AND t.status = 'published'
    AND NOT player_account_is_deleted(p.id)
    AND (NOT c.is_oku OR COALESCE((
      SELECT s.withdrawn_at IS NULL AND s.version >= '2026-12-29'
      FROM sensitive_data_consents s
      WHERE s.player_id = p.id AND s.category = 'health'
      ORDER BY s.id DESC
      LIMIT 1
    ), false));
$$;

REVOKE EXECUTE ON FUNCTION public_tournament_winners(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public_tournament_winners(uuid) TO anon, authenticated, service_role;

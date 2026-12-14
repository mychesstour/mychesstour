-- =============================================================================
-- One prize per player per tournament (#901).
--
-- A player could be entered as the winner of several prizes in one tournament:
-- Open 1st and Open 2nd, or Open 1st and a special prize. The unique indexes
-- only stopped the same player holding the SAME prize twice. Prizes are not
-- cumulative: a player wins at most one prize in a tournament, whichever
-- category, special prize or source of winners it comes from.
--
--   tournament_winners  uniq_tournament_winner becomes
--     uniq_tournament_winner_player (tournament_id, user_id). A tie still puts
--     DIFFERENT players on one prize.
--
--   prize_awards  uniq_live_prize_award becomes uniq_live_prize_award_player
--     (tournament_id, user_id) over live awards. Rejected (and withdrawn) or
--     failed awards fall out as before, so the winner can be entered again,
--     for that prize or another. Neither state is ever left again.
--
--   Across the two tables: a platform money prize's winners are prize_awards
--     rows and every other prize's are tournament_winners rows (#831), so an
--     index can't span them. refuse_second_prize, a BEFORE INSERT trigger on
--     both tables, refuses a player who already holds a live row in the other
--     one. It takes the tournament row lock first, as record_tournament_winner
--     and enter_prize_award already do, so two entries for one player can't
--     both pass the check, whichever path writes them.
--
--   Every refusal is 23505, the code a duplicate already raised, so the
--   routes' handling is unchanged.
--
--   Existing rows: staging holds one player recorded twice in a tournament
--   (the #901 report). The later rows of each player in a tournament's
--   tournament_winners are deleted, keeping the first entered; the organizer
--   can still correct it while the results are open. No live prize_awards
--   duplicates exist; awards move money, so the index creation fails loudly
--   rather than deleting one if any appear.
-- =============================================================================

DELETE FROM tournament_winners w
USING tournament_winners earlier
WHERE earlier.tournament_id = w.tournament_id
  AND earlier.user_id = w.user_id
  AND (earlier.entered_at, earlier.id) < (w.entered_at, w.id);

DROP INDEX uniq_tournament_winner;
CREATE UNIQUE INDEX uniq_tournament_winner_player
  ON tournament_winners (tournament_id, user_id);

DROP INDEX uniq_live_prize_award;
CREATE UNIQUE INDEX uniq_live_prize_award_player
  ON prize_awards (tournament_id, user_id)
  WHERE approval <> 'rejected' AND status <> 'failed';

-- =============================================
-- REFUSE SECOND PRIZE
-- BEFORE INSERT on tournament_winners and prize_awards: 23505 when the player
-- already holds a prize of the tournament in the other table. A second row in
-- the same table is left to its unique index.
-- =============================================
CREATE OR REPLACE FUNCTION refuse_second_prize()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM 1 FROM tournaments WHERE id = NEW.tournament_id FOR UPDATE;

  IF TG_TABLE_NAME = 'tournament_winners' THEN
    IF EXISTS (
      SELECT 1 FROM prize_awards a
      WHERE a.tournament_id = NEW.tournament_id
        AND a.user_id = NEW.user_id
        AND a.approval <> 'rejected'
        AND a.status <> 'failed'
    ) THEN
      RAISE EXCEPTION 'player % already holds a prize in tournament %', NEW.user_id, NEW.tournament_id
        USING ERRCODE = '23505', CONSTRAINT = 'one_prize_per_player';
    END IF;
  ELSIF NEW.approval <> 'rejected' AND NEW.status <> 'failed' THEN
    IF EXISTS (
      SELECT 1 FROM tournament_winners w
      WHERE w.tournament_id = NEW.tournament_id
        AND w.user_id = NEW.user_id
    ) THEN
      RAISE EXCEPTION 'player % already holds a prize in tournament %', NEW.user_id, NEW.tournament_id
        USING ERRCODE = '23505', CONSTRAINT = 'one_prize_per_player';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION refuse_second_prize() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER one_prize_per_player BEFORE INSERT ON tournament_winners
  FOR EACH ROW EXECUTE FUNCTION refuse_second_prize();
CREATE TRIGGER one_prize_per_player BEFORE INSERT ON prize_awards
  FOR EACH ROW EXECUTE FUNCTION refuse_second_prize();

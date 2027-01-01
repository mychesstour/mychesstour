-- =============================================================================
-- tournament_prizes (#1107)
-- One prize within a category, and who won it: a placement (1st, 2nd, …) or
-- the single prize of a special category. Cash, items or both. "Top 10 get
-- RM50 each" is ten rows, so each row has at most one winner. Organizers
-- hand over prizes themselves; the platform records who won (#831) and
-- moves no prize money. Merges the old tournament_winners into the prize it
-- records.
--
-- Two writers: replace_tournament_prizes saves the set while no prize has a
-- winner; record_tournament_winner / remove_tournament_winner set and clear
-- the winner from the last day of play through 2 days after it (venue date).
-- Earlier winners of a prize stay in audit_logs.
-- =============================================================================

CREATE TYPE prize_item AS ENUM ('trophy', 'medal', 'certificate', 'other');

CREATE TABLE tournament_prizes (
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  tournament_id     uuid NOT NULL,
  category_id       uuid NOT NULL,
  placement         smallint,
  cash_cents        integer,
  items             prize_item[] NOT NULL DEFAULT '{}',
  description       varchar(255),
  winner            uuid,
  winner_entered_by uuid,
  winner_entered_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT tournament_prizes_pkey PRIMARY KEY (id),
  -- The category must be the same tournament's.
  CONSTRAINT tournament_prizes_tournament_id_category_id_fkey FOREIGN KEY (tournament_id, category_id)
    REFERENCES tournament_prize_categories(tournament_id, id) ON DELETE CASCADE,
  CONSTRAINT tournament_prizes_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE CASCADE,
  -- Deleting a player clears the winner; the prize stays.
  CONSTRAINT tournament_prizes_winner_fkey FOREIGN KEY (winner)
    REFERENCES players(id) ON DELETE SET NULL,
  CONSTRAINT tournament_prizes_winner_entered_by_fkey FOREIGN KEY (winner_entered_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_tournament_prizes_cash_positive CHECK (cash_cents > 0),
  CONSTRAINT chk_tournament_prizes_description
    CHECK ((description IS NULL) OR (btrim(description) <> '')),
  CONSTRAINT chk_tournament_prizes_has_value
    CHECK ((cash_cents IS NOT NULL) OR (cardinality(items) > 0)),
  CONSTRAINT chk_tournament_prizes_other_described
    CHECK ((NOT ('other' = ANY (items))) OR (description IS NOT NULL)),
  CONSTRAINT chk_tournament_prizes_placement_positive CHECK (placement > 0),
  CONSTRAINT chk_tournament_prizes_winner_entered_at
    CHECK ((winner IS NULL) OR (winner_entered_at IS NOT NULL)),
  -- Cleared with the winner.
  CONSTRAINT chk_tournament_prizes_winner_entered_by
    CHECK ((winner_entered_by IS NULL) OR (winner IS NOT NULL))
);

-- One prize per placement, and at most one without a placement.
CREATE UNIQUE INDEX uq_tournament_prizes_placement
  ON tournament_prizes (category_id, placement) NULLS NOT DISTINCT;

-- Prizes aren't cumulative: one prize per player per tournament (#901).
CREATE UNIQUE INDEX uq_tournament_prizes_one_per_player
  ON tournament_prizes (tournament_id, winner)
  WHERE winner IS NOT NULL;

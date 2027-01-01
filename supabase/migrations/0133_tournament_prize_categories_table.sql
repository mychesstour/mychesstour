-- =============================================================================
-- tournament_prize_categories (#1106)
-- A tournament's prize groups (Open, U12, Best Female, …), one row per
-- category; a special prize is a category with a single prize and no
-- placement. Replaces the categories and special arrays of the old
-- tournaments.prizes jsonb. Written only by replace_tournament_prizes, which
-- comes with tournament_prizes (#1107).
-- =============================================================================

CREATE TABLE tournament_prize_categories (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  name          varchar(255) NOT NULL,
  sort_order    smallint NOT NULL,
  -- Whether the category is for OKU players (#1180). The organizer says so; the
  -- name doesn't decide it.
  is_oku        boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT tournament_prize_categories_pkey PRIMARY KEY (id),
  CONSTRAINT tournament_prize_categories_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE CASCADE,
  CONSTRAINT chk_tournament_prize_categories_name CHECK (btrim(name) <> ''),
  CONSTRAINT chk_tournament_prize_categories_sort_order CHECK (sort_order >= 0)
);

-- The target of the same-tournament foreign key from tournament_prizes.
CREATE UNIQUE INDEX uq_tournament_prize_categories_tournament_id
  ON tournament_prize_categories (tournament_id, id);

CREATE UNIQUE INDEX uq_tournament_prize_categories_name
  ON tournament_prize_categories (tournament_id, lower(btrim(name)));

CREATE UNIQUE INDEX uq_tournament_prize_categories_sort_order
  ON tournament_prize_categories (tournament_id, sort_order);

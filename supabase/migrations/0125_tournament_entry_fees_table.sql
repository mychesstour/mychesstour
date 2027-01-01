-- =============================================================================
-- tournament_entry_fees (#1104)
-- A tournament's entry fees, one row per fee (replaces tournaments.entry_fees
-- jsonb): the standard fee anyone eligible pays, plus optional fees with
-- their own price for the players who qualify (titled players, a rating
-- band, an age band, a nationality, players with an approved OKU card). A fee
-- has one kind of condition, its tier's; kinds aren't combined. Several fees
-- may share a tier with different conditions; only standard and oku, which
-- have no condition columns, are one per tournament. A player pays one fee
-- they qualify for, on top of meeting the tournament's restrictions. There is no
-- fee for unrated players: the standard fee is what a player who qualifies
-- for nothing else pays, so a cheaper rating_based fee does that job.
--
-- Written only by replace_tournament_entry_fees (0126), which saves the whole
-- set, numbers the fees 1, 2, 3, … in the order given (id is the fee's
-- number within the tournament), and refuses once any registration exists;
-- from then on only an approved reschedule moves early_bird_until and
-- late_from by the shift. Checkout prices from this table.
--
-- Price of a tier: amount_cents, minus early_bird_discount_cents before
-- early_bird_until, or plus late_fee_cents from late_from until registration
-- closes. A free tier has neither. Rating and age are judged as for the
-- tournament's restrictions (age by tournaments.age_cutoff).
-- The period rules against the tournament's dates
-- (trg_tournament_entry_fees_periods) come with tournament_schedules (#1105).
-- =============================================================================

CREATE TYPE entry_fee_tier AS ENUM ('standard', 'titled_players', 'rating_based', 'age_based', 'nationality', 'oku');

CREATE TABLE tournament_entry_fees (
  id                        smallint NOT NULL,
  tournament_id             uuid NOT NULL,
  tier                      entry_fee_tier NOT NULL,
  amount_cents              integer NOT NULL,
  titles                    chess_title[],
  min_rating                smallint,
  max_rating                smallint,
  min_age                   smallint,
  max_age                   smallint,
  nationality               char(2),
  early_bird_until          timestamptz,
  early_bird_discount_cents integer,
  late_from                 timestamptz,
  late_fee_cents            integer,
  created_at                timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT tournament_entry_fees_pkey PRIMARY KEY (tournament_id, id),
  CONSTRAINT tournament_entry_fees_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE CASCADE,
  CONSTRAINT chk_tournament_entry_fees_id CHECK (id >= 1),
  CONSTRAINT chk_tournament_entry_fees_amount CHECK ((amount_cents = 0) OR (amount_cents >= min_paid_entry_cents())),
  CONSTRAINT chk_tournament_entry_fees_titles
    CHECK ((tier = 'titled_players') = (COALESCE(cardinality(titles), 0) > 0)),
  CONSTRAINT chk_tournament_entry_fees_rating
    CHECK ((tier = 'rating_based') = ((min_rating IS NOT NULL) OR (max_rating IS NOT NULL))),
  CONSTRAINT chk_tournament_entry_fees_rating_range
    CHECK ((min_rating > 0) AND (max_rating > 0) AND (min_rating <= max_rating)),
  CONSTRAINT chk_tournament_entry_fees_age
    CHECK ((tier = 'age_based') = ((min_age IS NOT NULL) OR (max_age IS NOT NULL))),
  CONSTRAINT chk_tournament_entry_fees_age_range
    CHECK ((min_age >= 0) AND (max_age > 0) AND (min_age < max_age)),
  CONSTRAINT chk_tournament_entry_fees_nationality
    CHECK ((tier = 'nationality') = (nationality IS NOT NULL)),
  CONSTRAINT chk_tournament_entry_fees_nationality_iso CHECK (nationality ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_tournament_entry_fees_early_bird_shape
    CHECK ((early_bird_until IS NULL) = (early_bird_discount_cents IS NULL)),
  -- The discounted fee is still a paid entry (min_paid_entry_cents, 0114), so a free tier has no early bird.
  CONSTRAINT chk_tournament_entry_fees_early_bird_discount
    CHECK ((early_bird_discount_cents IS NULL)
           OR ((early_bird_discount_cents > 0) AND (amount_cents - early_bird_discount_cents >= min_paid_entry_cents()))),
  CONSTRAINT chk_tournament_entry_fees_late_fee_shape
    CHECK ((late_from IS NULL) = (late_fee_cents IS NULL)),
  -- A free tier has no late fee.
  CONSTRAINT chk_tournament_entry_fees_late_fee
    CHECK ((late_fee_cents IS NULL) OR ((late_fee_cents > 0) AND (amount_cents > 0))),
  CONSTRAINT chk_tournament_entry_fees_periods_order CHECK (early_bird_until <= late_from)
);

-- One standard and at most one OKU fee per tournament.
CREATE UNIQUE INDEX uq_tournament_entry_fees_one_unconditioned
  ON tournament_entry_fees (tournament_id, tier)
  WHERE tier IN ('standard', 'oku');

-- =============================================================================
-- tournaments (#1102)
-- A tournament run by an organization. Drafts may leave fields empty;
-- publishing requires them (the chk_tournaments_*_set CHECKs). Holds only
-- what anyone may read once the tournament is published: the commission
-- terms, who published it and the payout beneficiary are in
-- tournament_details (#1103), entry fees in tournament_entry_fees (#1104).
-- Every tournament has a tournament_details row (trg_tournaments_has_details,
-- with that table).
--
-- Age rules: min_age, max_age and the age_based fees judge a player's age by
-- age_cutoff, the organizer's choice; the date comes from start_date:
--   january_1    1 January of the start year (FIDE and MCF, the default)
--   birthday     the start date: the player's real age on the first day
--   december_31  31 December of the start year
-- min_age is inclusive, max_age exclusive (a U12 event sets 12). On
-- january_1 a player who reaches max_age that very day still counts as under
-- it: FIDE asks who reached the age before 1 January. meets_age_rule (0118)
-- is the rule.
--
-- Rating cap: max_rating applies to the rating the tournament is rated on
-- (FIDE list for time_control_category if is_fide_rated, else national if
-- is_national_rated, else FIDE then national); an unrated player may enter.
--
-- Deleting the organization deletes its tournaments; one with a registration
-- or any money record can't be deleted (those references restrict), so
-- neither can its organization.
-- =============================================================================

CREATE TYPE tournament_format AS ENUM ('swiss', 'round_robin', 'knockout');
CREATE TYPE time_control_category AS ENUM ('classical', 'rapid', 'blitz');
CREATE TYPE age_cutoff AS ENUM ('january_1', 'birthday', 'december_31');
CREATE TYPE tournament_status AS ENUM ('draft', 'published', 'cancelled');

CREATE TABLE tournaments (
  id                     uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id        uuid NOT NULL,
  name                   varchar(255) NOT NULL,
  slug                   varchar(255),
  description            text,
  venue_name             varchar(255),
  venue_city             varchar(100),
  venue_state            varchar(50),
  venue_country          char(2) NOT NULL DEFAULT 'MY',
  timezone               varchar(64) NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
  start_date             date,
  end_date               date,
  registration_deadline  timestamptz,
  format                 tournament_format,
  rounds                 smallint,
  time_control_category  time_control_category,
  base_minutes           smallint NOT NULL DEFAULT 0,
  increment_seconds      smallint NOT NULL DEFAULT 0,
  delay_seconds          smallint NOT NULL DEFAULT 0,
  is_fide_rated          boolean NOT NULL DEFAULT false,
  is_national_rated      boolean NOT NULL DEFAULT false,
  max_rating             smallint,
  min_age                smallint,
  max_age                smallint,
  age_cutoff             age_cutoff,
  nationality            char(2),
  gender                 gender,
  max_participants       smallint,
  status                 tournament_status NOT NULL DEFAULT 'draft',
  published_at           timestamptz,
  registration_closed_at timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT tournaments_pkey PRIMARY KEY (id),
  CONSTRAINT tournaments_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT chk_tournaments_dates_order CHECK (end_date >= start_date),
  CONSTRAINT chk_tournaments_published_at
    CHECK ((published_at IS NULL)
           OR ((published_at <= registration_deadline)
               AND (published_at <= ((start_date)::timestamp AT TIME ZONE timezone)))),
  CONSTRAINT chk_tournaments_registration_closed_at
    CHECK ((registration_closed_at IS NULL) OR (registration_closed_at <= registration_deadline)),
  CONSTRAINT chk_tournaments_registration_deadline
    CHECK (registration_deadline < ((start_date + 1)::timestamp AT TIME ZONE timezone)),
  CONSTRAINT chk_tournaments_dates_set
    CHECK ((status = 'draft')
           OR ((start_date IS NOT NULL) AND (end_date IS NOT NULL) AND (registration_deadline IS NOT NULL))),
  CONSTRAINT chk_tournaments_draft_published_at CHECK ((status = 'draft') = (published_at IS NULL)),
  CONSTRAINT chk_tournaments_draft_registration_closed_at
    CHECK ((status = 'draft') = (registration_closed_at IS NULL)),
  CONSTRAINT chk_tournaments_draft_slug CHECK ((status = 'draft') = (slug IS NULL)),
  CONSTRAINT chk_tournaments_format_set
    CHECK ((status = 'draft')
           OR ((format IS NOT NULL) AND (rounds IS NOT NULL)
               AND (time_control_category IS NOT NULL) AND (base_minutes > 0))),
  -- NULL is no limit, on a draft and once published.
  CONSTRAINT chk_tournaments_max_participants CHECK (max_participants > 0),
  CONSTRAINT chk_tournaments_venue_not_blank
    CHECK (((venue_name IS NULL) OR (btrim(venue_name) <> ''))
           AND ((venue_city IS NULL) OR (btrim(venue_city) <> ''))
           AND ((venue_state IS NULL) OR (btrim(venue_state) <> ''))),
  CONSTRAINT chk_tournaments_venue_set
    CHECK ((status = 'draft')
           OR ((venue_name IS NOT NULL) AND (venue_city IS NOT NULL) AND (venue_state IS NOT NULL))),
  CONSTRAINT chk_tournaments_base_minutes CHECK (base_minutes >= 0),
  -- FIDE's rule, on the time for 60 moves: base minutes plus 60 × the
  -- increment (= increment_seconds minutes). Blitz is 10 minutes or less,
  -- rapid more than 10 and less than 60, classical 60 or more. Delay isn't
  -- counted, as in the FIDE Laws. Drafts are checked too, once both are set.
  CONSTRAINT chk_tournaments_time_control_category
    CHECK ((time_control_category IS NULL) OR (base_minutes = 0)
           OR (CASE time_control_category
                 WHEN 'blitz' THEN base_minutes + increment_seconds <= 10
                 WHEN 'rapid' THEN base_minutes + increment_seconds > 10
                                   AND base_minutes + increment_seconds < 60
                 WHEN 'classical' THEN base_minutes + increment_seconds >= 60
               END)),
  CONSTRAINT chk_tournaments_delay_seconds CHECK (delay_seconds >= 0),
  CONSTRAINT chk_tournaments_increment_seconds CHECK (increment_seconds >= 0),
  CONSTRAINT chk_tournaments_rounds_positive CHECK (rounds > 0),
  CONSTRAINT chk_tournaments_max_rating CHECK (max_rating > 0),
  CONSTRAINT chk_tournaments_max_age CHECK (max_age > 0),
  CONSTRAINT chk_tournaments_min_age CHECK (min_age > 0),
  CONSTRAINT chk_tournaments_age_range CHECK (min_age < max_age),
  -- An age_based fee needs it too (trg_tournament_entry_fees_age_cutoff).
  CONSTRAINT chk_tournaments_age_cutoff_set
    CHECK (((min_age IS NULL) AND (max_age IS NULL)) OR (age_cutoff IS NOT NULL)),
  CONSTRAINT chk_tournaments_nationality_iso CHECK (nationality ~ '^[A-Z]{2}$'),
  CONSTRAINT chk_tournaments_venue_country_iso CHECK (venue_country ~ '^[A-Z]{2}$')
);

CREATE UNIQUE INDEX uq_tournaments_slug ON tournaments (slug);

-- A published tournament's name is taken for good, past ones included, case
-- ignored. Drafts and cancelled tournaments don't hold a name.
CREATE UNIQUE INDEX uq_tournaments_name_published
  ON tournaments (lower(name))
  WHERE status = 'published';

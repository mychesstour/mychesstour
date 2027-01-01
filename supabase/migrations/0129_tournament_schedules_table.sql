-- =============================================================================
-- tournament_schedules (#1105)
-- A tournament's agenda (#524), one row per item (was
-- tournament_schedule_items). Times are wall-clock times at the venue
-- (timestamp, was timestamptz), read in tournaments.timezone: "Round 1 at
-- 09:00" stays 09:00 if the tournament's timezone is corrected. Where an
-- instant is needed (reminders, comparisons with now()) it is
-- starts_at AT TIME ZONE tournaments.timezone. Written only by
-- replace_tournament_schedule; sort_order is the item's position from 0.
-- =============================================================================

CREATE TABLE tournament_schedules (
  tournament_id uuid NOT NULL,
  title         varchar(120) NOT NULL,
  starts_at     timestamp NOT NULL,
  ends_at       timestamp NOT NULL,
  sort_order    smallint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT tournament_schedules_pkey PRIMARY KEY (tournament_id, sort_order),
  CONSTRAINT tournament_schedules_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE CASCADE,
  CONSTRAINT chk_tournament_schedules_order CHECK (ends_at >= starts_at),
  CONSTRAINT chk_tournament_schedules_sort_order CHECK (sort_order >= 0),
  CONSTRAINT chk_tournament_schedules_title CHECK (btrim(title) <> '')
);

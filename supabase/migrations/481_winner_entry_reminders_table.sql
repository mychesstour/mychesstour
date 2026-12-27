-- =============================================================================
-- winner_entry_reminders (#1120)
-- Reminder emails asking organizers to enter their winners (#832; was
-- winner_reminders, which read as reminders sent to winners), one row per
-- tournament and stage, while a tournament with prizes has no winner
-- entered. 'first' goes out the day after the last day of play, 'second'
-- the day after the first (was 7 days), by venue date, so both land before
-- the results are final on the 3rd day after the tournament. No third
-- stage. Written only by claim_winner_entry_reminders.
-- =============================================================================

CREATE TYPE winner_entry_reminder_stage AS ENUM ('first', 'second');

CREATE TABLE winner_entry_reminders (
  tournament_id uuid NOT NULL,
  stage         winner_entry_reminder_stage NOT NULL,
  sent_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT winner_entry_reminders_pkey PRIMARY KEY (tournament_id, stage),
  CONSTRAINT winner_entry_reminders_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE CASCADE
);

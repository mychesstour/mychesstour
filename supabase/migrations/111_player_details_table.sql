-- =============================================================================
-- player_details (#1083)
-- The private part of a player, one row per player, written in the same
-- transaction as the players row (signup, adding a dependent). Readable by the
-- player, whoever acts for them (can_act_for) and platform admins. Organizers
-- have no policy here, since a row policy would show them the contact and ID
-- columns too: they get their registrants' date of birth from a roster
-- function that checks registration.read, and public pages get the
-- whole-year age from a function, so the date never leaves the database.
--
-- contact_email is set only for a dependent (players.user_id IS NULL); that
-- rule reads players, so a trigger enforces it, not a CHECK.
-- =============================================================================

CREATE TYPE id_type AS ENUM ('nric', 'passport');

CREATE TABLE player_details (
  player_id     uuid NOT NULL,
  date_of_birth date NOT NULL,
  contact_email varchar(255),
  id_type       id_type,
  id_hash       char(64),
  id_last4      char(4),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT player_details_pkey PRIMARY KEY (player_id),
  CONSTRAINT player_details_player_id_fkey FOREIGN KEY (player_id)
    REFERENCES players(id) ON DELETE CASCADE,
  CONSTRAINT chk_player_details_contact_email_lower
    CHECK (contact_email = lower(contact_email))
);

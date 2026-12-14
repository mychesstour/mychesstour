-- =============================================================================
-- Leave unset tournament draft fields NULL and check dates at the venue (#988,
-- from the second #861 review).
--
-- Dates at the venue. chk_registration_deadline and chk_published_at compared
-- with start_date::timestamptz, which is midnight in the session timezone (UTC
-- on Supabase), not at the venue. For a venue at UTC+8 that let a deadline run
-- to 08:00 local time on the first day. Both now use the venue's start instant,
-- start_date::timestamp AT TIME ZONE timezone, as tournament_start_instant
-- does. A NULL date (a draft) passes, as a CHECK on NULL does.
--
-- Drafts store NULL, not stand-ins. A draft saved before a field was filled got
-- 2099-12-31 dates, a 2099-12-30T23:59:59Z deadline, '' venue text and 2
-- participants. start_date, end_date, registration_deadline, venue_name,
-- venue_state, venue_address and max_participants become nullable, and are
-- required once the tournament leaves draft. Venue text, when set, can't be
-- blank. Existing drafts' stand-in dates and blank venue text become NULL; a
-- max_participants of 2 is a real value too, so it is left alone.
--
-- Two-way and publish-time rules:
--   (status = 'draft') = (commission_rate IS NULL). fix_commission_rate (006)
--     already keeps this, and nothing moves a tournament back to draft.
--   Out of draft, format_type, rounds and pairing_system are set and
--     base_minutes > 0. Publish validation already requires this.
-- =============================================================================

ALTER TABLE tournaments
  ALTER COLUMN start_date            DROP NOT NULL,
  ALTER COLUMN end_date              DROP NOT NULL,
  ALTER COLUMN registration_deadline DROP NOT NULL,
  ALTER COLUMN venue_name            DROP NOT NULL,
  ALTER COLUMN venue_state           DROP NOT NULL,
  ALTER COLUMN venue_address         DROP NOT NULL,
  ALTER COLUMN max_participants      DROP NOT NULL;

UPDATE tournaments
  SET start_date = CASE WHEN start_date = DATE '2099-12-31' THEN NULL ELSE start_date END,
      end_date   = CASE WHEN end_date   = DATE '2099-12-31' THEN NULL ELSE end_date END,
      registration_deadline = CASE
        WHEN registration_deadline = TIMESTAMPTZ '2099-12-30 23:59:59+00' THEN NULL
        ELSE registration_deadline
      END,
      venue_name    = NULLIF(btrim(venue_name), ''),
      venue_state   = NULLIF(btrim(venue_state), ''),
      venue_address = NULLIF(btrim(venue_address), '')
  WHERE status = 'draft';

ALTER TABLE tournaments
  DROP CONSTRAINT chk_registration_deadline,
  DROP CONSTRAINT chk_published_at,
  DROP CONSTRAINT chk_commission_rate_fixed;

ALTER TABLE tournaments
  ADD CONSTRAINT chk_registration_deadline
    CHECK (registration_deadline <= (start_date::timestamp AT TIME ZONE timezone)),
  ADD CONSTRAINT chk_published_at
    CHECK (published_at IS NULL OR (
      published_at <= registration_deadline
      AND published_at <= (start_date::timestamp AT TIME ZONE timezone)
    )),
  ADD CONSTRAINT chk_commission_rate_fixed
    CHECK ((status = 'draft') = (commission_rate IS NULL)),
  ADD CONSTRAINT chk_tournament_dates_set
    CHECK (status = 'draft' OR (
      start_date IS NOT NULL AND end_date IS NOT NULL AND registration_deadline IS NOT NULL
    )),
  ADD CONSTRAINT chk_tournament_venue_set
    CHECK (status = 'draft' OR (
      venue_name IS NOT NULL AND venue_state IS NOT NULL AND venue_address IS NOT NULL
    )),
  ADD CONSTRAINT chk_tournament_venue_not_blank
    CHECK (
      (venue_name IS NULL OR btrim(venue_name) <> '')
      AND (venue_state IS NULL OR btrim(venue_state) <> '')
      AND (venue_address IS NULL OR btrim(venue_address) <> '')
    ),
  ADD CONSTRAINT chk_tournament_max_participants_set
    CHECK (status = 'draft' OR max_participants IS NOT NULL),
  ADD CONSTRAINT chk_tournament_format_set
    CHECK (status = 'draft' OR (
      format_type IS NOT NULL AND rounds IS NOT NULL AND pairing_system IS NOT NULL
      AND base_minutes > 0
    ));

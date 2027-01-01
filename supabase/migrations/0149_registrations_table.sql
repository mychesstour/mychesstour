-- =============================================================================
-- registrations (#1110)
-- A player's place in a tournament, and its payment state.
--   pending_payment  a checkout attempt is open; holds a seat until its due_at
--   confirmed        paid; stays confirmed if the tournament is cancelled
--                    (the money going back is on refunds)
--   cancelled        the payment didn't complete, for cancellation_reason; no
--                    seat. A new checkout reuses the row; after
--                    payment_expired a late paid webhook can still confirm it
--   withdrawn        took the refund after a reschedule; final
--                    (guard_withdrawn_registration)
-- Entry order is confirmed_at, then created_at, then id. "Will play" also
-- depends on tournaments.status: read active_registrations for that.
-- The current_payment_id foreign key comes with payments (#1112).
-- =============================================================================

CREATE TYPE registration_status AS ENUM ('pending_payment', 'confirmed', 'cancelled', 'withdrawn');

CREATE TYPE registration_cancellation_reason AS ENUM ('payment_failed', 'payment_expired', 'checkout_superseded');

CREATE TABLE registrations (
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  tournament_id       uuid NOT NULL,
  player_id           uuid,
  entry_fee_id        smallint NOT NULL,
  status              registration_status NOT NULL DEFAULT 'pending_payment',
  created_at          timestamptz NOT NULL DEFAULT now(),
  confirmed_at        timestamptz,
  cancelled_at        timestamptz,
  cancellation_reason registration_cancellation_reason,
  current_payment_id  bigint,

  CONSTRAINT registrations_pkey PRIMARY KEY (id),
  CONSTRAINT registrations_player_id_fkey FOREIGN KEY (player_id)
    REFERENCES players(id) ON DELETE SET NULL,
  CONSTRAINT registrations_tournament_id_fkey FOREIGN KEY (tournament_id)
    REFERENCES tournaments(id) ON DELETE RESTRICT,
  -- The fee must be the same tournament's.
  CONSTRAINT registrations_tournament_id_entry_fee_id_fkey FOREIGN KEY (tournament_id, entry_fee_id)
    REFERENCES tournament_entry_fees(tournament_id, id) ON DELETE RESTRICT,
  CONSTRAINT uq_registrations_player_tournament UNIQUE (player_id, tournament_id),
  CONSTRAINT chk_registrations_cancelled_at
    CHECK ((cancelled_at IS NULL) OR (cancelled_at >= created_at)),
  CONSTRAINT chk_registrations_cancelled_fields_consistent
    CHECK ((status IN ('cancelled', 'withdrawn')) = (cancelled_at IS NOT NULL)),
  CONSTRAINT chk_registrations_confirmed_at
    CHECK ((confirmed_at IS NULL) OR (confirmed_at >= created_at)),
  CONSTRAINT chk_registrations_cancellation_reason
    CHECK ((status = 'cancelled') = (cancellation_reason IS NOT NULL)),
  CONSTRAINT chk_registrations_confirmed_shape
    CHECK ((status IN ('confirmed', 'withdrawn')) = (confirmed_at IS NOT NULL))
);

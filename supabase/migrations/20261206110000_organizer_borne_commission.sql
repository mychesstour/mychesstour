-- =============================================================================
-- 8% platform commission, always borne by the organizer (#851, part of #850).
--
-- Players pay exactly the entry fee. The commission is deducted from the
-- organizer's revenue, and organizers no longer choose to pass it on or split
-- it. With organizer_commission_pct = 10 (the whole commission, on the 0–10
-- scale), compute_registration_amounts gives player_commission_cents = 0 and
-- gross_amount_cents = the entry fee, so neither it nor the refund and payout
-- functions change. MCT's commission still rounds down to the sen:
-- floor(entry_fee_cents * 8 / 100), so RM25.01 gives 200 sen and RM22.00 gives
-- 176.
--
--   Defaults  commission_rate 8 (was 10), organizer_commission_pct 10 (was 0).
--     #856 replaces the fixed 8% with a commission schedule and fixes each
--     tournament's rate when it's published.
--
--   Existing tournaments  each tournament keeps a snapshot of its terms, and
--     guard_tournament_paid_fields freezes them once anyone has paid. Every
--     tournament with no paid registration (drafts, unpaid published ones,
--     pending_funding) moves to the new terms here. Tournaments with a paid
--     registration keep the terms their players paid under. Production had no
--     tournaments when this was written. A payment attempt already priced
--     under the old terms keeps its own amounts and still settles against them.
--
--   guard_organizer_borne_commission  refuses a new tournament, or a change to
--     an existing one, that would pass any commission to the player
--     (organizer_commission_pct other than 10). It is a trigger rather than a
--     CHECK because a CHECK is re-tested on every update of a row: the
--     tournaments that keep their old terms could then never be edited,
--     closed or completed again. An update that leaves the value alone is
--     allowed, so those tournaments stay writable. The ledger columns
--     (organizer_commission_cents, player_commission_cents) stay, because the
--     refund and payout functions and tournament_payout_summary read them.
--
-- Staging when this was written: 59 tournaments with paid registrations kept
-- their terms (rate 10; organizer share 0, 3, 5 or 10), and 20 without moved.
-- =============================================================================

ALTER TABLE tournaments
  ALTER COLUMN commission_rate SET DEFAULT 8,
  ALTER COLUMN organizer_commission_pct SET DEFAULT 10;

COMMENT ON COLUMN tournaments.commission_rate IS
  'The platform commission (%) this tournament was set up with. Default 8; #856 replaces the default with a commission schedule.';
COMMENT ON COLUMN tournaments.organizer_commission_pct IS
  'The organizer''s share of the commission on a 0–10 scale. Always 10 (organizer-borne) since #851; lower values survive only on tournaments that had paid registrations before then.';

UPDATE tournaments t
SET commission_rate = 8,
    organizer_commission_pct = 10
WHERE (t.commission_rate, t.organizer_commission_pct) IS DISTINCT FROM (8, 10)
  AND NOT EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tournament_id = t.id
      AND p.type = 'registration'
      AND p.status = 'paid'
  );

CREATE OR REPLACE FUNCTION guard_organizer_borne_commission()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.organizer_commission_pct <> 10
     AND (TG_OP = 'INSERT'
          OR NEW.organizer_commission_pct IS DISTINCT FROM OLD.organizer_commission_pct) THEN
    RAISE EXCEPTION
      'organizer_commission_pct must be 10: the commission is borne by the organizer, got %',
      NEW.organizer_commission_pct
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_organizer_borne_commission
  BEFORE INSERT OR UPDATE OF organizer_commission_pct ON tournaments
  FOR EACH ROW EXECUTE FUNCTION guard_organizer_borne_commission();

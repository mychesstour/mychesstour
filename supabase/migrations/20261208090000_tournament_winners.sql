-- =============================================================================
-- Tournament winners (#831).
--
-- Organizers could only name winners when MY Chess Tour distributes the prizes
-- (#523), and only for prizes with money. This records the winners of every
-- tournament that declares prizes, whoever pays them and whether or not they
-- carry money (trophies, medals, certificates, a category with places but no
-- amounts).
--
--   tournament_winners  one row per winner of a declared prize: a category's
--     place, or a special prize by name with place NULL. Ties are several rows
--     for one prize; the same player can't hold one prize twice. No money moves
--     and nothing is reviewed, so the rows live apart from prize_awards, which
--     every money function reads.
--
--   A platform-distributed prize WITH money is never stored here. Its winners
--   are its prize_awards rows, entered through enter_prize_award and approved
--   by an admin, unchanged. record_tournament_winner refuses such a prize
--   (prize_paid_by_platform), so each prize has exactly one source of winners
--   and the results can never disagree with what was paid.
--
--   record_tournament_winner(tournament, category, place, user, entered_by)
--     The same checks as enter_prize_award, apart from the money ones: the
--     tournament is published, not cancelled and has no cancellation under
--     review; its last day of play has arrived in the venue's timezone; the
--     prize is declared (any amount, including none); the winner holds a
--     confirmed registration. 23505 on a duplicate.
--
--   remove_tournament_winner(winner)  takes a result back, to enter the right
--     player. The audit trail keeps the deleted row.
--
--   Results are final 30 days after the last day of play (venue timezone):
--   both functions refuse with results_final from then on, so what players
--   see stops changing. Platform awards keep their own process.
--
--   Permission: the routes gate on tournament.edit (owner and admin). No money
--   moves, so recording results needs no payout permission.
--
--   user_id cascades: a deleted account takes its results with it, as it
--   takes the player's other personal data.
--
--   audit_trigger_func  adds tournament_winners to the tables whose
--   organization is read through tournament_id. Body otherwise unchanged from
--   003_functions_triggers.sql.
-- =============================================================================

CREATE TABLE tournament_winners (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments(id) ON DELETE RESTRICT,
  -- Which declared prize: a category name with its place, or a special prize's
  -- name with place NULL. Checked against tournaments.prizes when entered.
  category      varchar(255) NOT NULL,
  place         varchar(50),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entered_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  entered_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE tournament_winners IS
  'Winners of declared prizes that move no money through MY Chess Tour (#831). A platform-distributed money prize''s winners are its prize_awards rows instead. Written only by record_tournament_winner and remove_tournament_winner.';

-- A tie puts DIFFERENT players on one prize, which this allows.
CREATE UNIQUE INDEX uniq_tournament_winner
  ON tournament_winners (tournament_id, category, COALESCE(place, ''), user_id);
CREATE INDEX idx_tournament_winners_user ON tournament_winners (user_id);

ALTER TABLE tournament_winners ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Org members can view their tournaments' winners"
ON tournament_winners FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM tournaments t
    WHERE t.id = tournament_winners.tournament_id
      AND has_org_permission(app_user_id(), t.organization_id, 'tournament.view')
  )
);

CREATE POLICY "Winners can view their own results"
ON tournament_winners FOR SELECT
USING (can_act_for(user_id));

CREATE POLICY "Platform admins full access to tournament winners"
ON tournament_winners FOR ALL
USING (has_global_permission(app_user_id(), 'platform.manage'));

REVOKE UPDATE, INSERT, DELETE ON tournament_winners FROM anon, authenticated;

-- =============================================
-- AUDIT TRAIL TRIGGER
-- Generic trigger for all audited tables.
-- TG_ARGV[0]: column name for record_id (defaults to 'id')
-- Resolves organization_id from source table for RLS scoping.
-- Reads app.audit_context session var for context tagging.
-- Sensitive columns are redacted per-table before the snapshot is written.
-- =============================================
CREATE OR REPLACE FUNCTION audit_trigger_func()
RETURNS TRIGGER AS $$
DECLARE
  v_record_id  text;
  v_org_id     uuid;
  v_old        jsonb;
  v_new        jsonb;
  v_changed_by uuid;
  v_pk_col     text := COALESCE(TG_ARGV[0], 'id');
  v_claims     jsonb := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  v_headers    jsonb;
  v_actor      text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old := row_to_json(OLD)::jsonb;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new := row_to_json(NEW)::jsonb;
  END IF;

  IF TG_OP = 'UPDATE'
     AND TG_TABLE_NAME = 'registrations'
     AND (v_old - 'current_payment_id') = (v_new - 'current_payment_id') THEN
    RETURN NEW;
  END IF;

  v_record_id := COALESCE(v_new, v_old) ->> v_pk_col;

  v_old := redact_audit_snapshot(TG_TABLE_NAME, v_old);
  v_new := redact_audit_snapshot(TG_TABLE_NAME, v_new);

  IF TG_TABLE_NAME = 'organizations' THEN
    v_org_id := v_record_id::uuid;
  ELSIF TG_TABLE_NAME IN (
    'organization_memberships', 'tournaments', 'payments', 'payouts',
    'organization_bank_accounts', 'organization_documents', 'prize_awards',
    'organization_invitations'
  ) THEN
    v_org_id := (COALESCE(v_new, v_old) ->> 'organization_id')::uuid;
  ELSIF TG_TABLE_NAME IN (
    'registrations', 'prize_fundings', 'checkout_attempts', 'tournament_winners'
  ) THEN
    SELECT t.organization_id INTO v_org_id
    FROM tournaments t
    WHERE t.id = (COALESCE(v_new, v_old) ->> 'tournament_id')::uuid;
  ELSIF TG_TABLE_NAME = 'refunds' THEN
    SELECT t.organization_id INTO v_org_id
    FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.id = (COALESCE(v_new, v_old) ->> 'registration_id')::uuid;
  END IF;

  IF v_claims ->> 'role' = 'service_role' THEN
    v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  END IF;

  SELECT u.id INTO v_changed_by
  FROM public.users u
  WHERE u.auth_user_id = NULLIF(v_claims ->> 'sub', '')::uuid;

  IF v_changed_by IS NULL THEN
    v_actor := COALESCE(
      NULLIF(current_setting('app.audit_actor', true), ''),
      v_headers ->> 'x-audit-actor'
    );
    IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT u.id INTO v_changed_by FROM public.users u WHERE u.id = v_actor::uuid;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (table_name, record_id, action, changed_by, organization_id, context, old_data, new_data)
  VALUES (
    TG_TABLE_NAME,
    v_record_id,
    TG_OP::audit_action,
    v_changed_by,
    v_org_id,
    left(COALESCE(
      NULLIF(current_setting('app.audit_context', true), ''),
      NULLIF(v_headers ->> 'x-audit-context', ''),
      'trigger'
    ), 100),
    v_old,
    v_new
  );

  RETURN COALESCE(NEW, OLD);
EXCEPTION
  WHEN OTHERS THEN
    RAISE EXCEPTION 'audit_trigger_func failed on % (%): % (SQLSTATE: %)', TG_TABLE_NAME, TG_OP, SQLERRM, SQLSTATE
      USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON tournament_winners
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

-- =============================================
-- IS DECLARED PRIZE
-- Whether the prizes document declares this prize, with or without money: a
-- category's place, or (place NULL) a special prize by name. Matched the way
-- declared_prize_amount_cents matches, ignoring surrounding spaces.
-- =============================================
CREATE OR REPLACE FUNCTION is_declared_prize(
  p_prizes   jsonb,
  p_category text,
  p_place    text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_place IS NULL THEN EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_prizes->'special') = 'array'
                  THEN p_prizes->'special' ELSE '[]'::jsonb END) s
      WHERE btrim(s->>'name') = btrim(p_category)
    )
    ELSE EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(p_prizes->'categories') = 'array'
                  THEN p_prizes->'categories' ELSE '[]'::jsonb END) c,
           jsonb_array_elements(
             CASE WHEN jsonb_typeof(c->'entries') = 'array'
                  THEN c->'entries' ELSE '[]'::jsonb END) e
      WHERE btrim(c->>'name') = btrim(p_category)
        AND btrim(e->>'place') = btrim(p_place)
    )
  END;
$$;

-- =============================================
-- RECORD TOURNAMENT WINNER
-- Refusals are P0001 'TOURNAMENT_WINNER_NOT_ALLOWED: <code>'; a missing
-- tournament is P0002; a duplicate is 23505 (uniq_tournament_winner). Takes the
-- tournament row lock, as enter_prize_award does, so it is ordered against a
-- prize edit or a cancellation.
-- =============================================
CREATE OR REPLACE FUNCTION record_tournament_winner(
  p_tournament_id uuid,
  p_category      text,
  p_place         text,
  p_user_id       uuid,
  p_entered_by    uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
  v_category   text := btrim(p_category);
  v_place      text := NULLIF(btrim(p_place), '');
  v_today      date;
  v_id         uuid;
BEGIN
  IF v_category IS NULL OR v_category = '' THEN
    RAISE EXCEPTION 'category is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;

  IF v_tournament.status = 'cancelled' THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF v_tournament.status <> 'published' THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_not_published' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tournament_cancellation_requests c
    WHERE c.tournament_id = p_tournament_id AND c.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: cancellation_pending' USING ERRCODE = 'P0001';
  END IF;

  v_today := (now() AT TIME ZONE v_tournament.timezone)::date;
  IF v_today < v_tournament.end_date THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: tournament_not_finished' USING ERRCODE = 'P0001';
  END IF;
  IF v_today > v_tournament.end_date + 30 THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' USING ERRCODE = 'P0001';
  END IF;

  IF NOT is_declared_prize(v_tournament.prizes, v_category, v_place) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: prize_not_declared' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(v_tournament.prizes->>'distribution', 'organizer') = 'platform'
     AND COALESCE(declared_prize_amount_cents(v_tournament.prizes, v_category, v_place), 0) > 0 THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: prize_paid_by_platform' USING ERRCODE = 'P0001';
  END IF;

  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM registrations r
    WHERE r.tournament_id = p_tournament_id AND r.user_id = p_user_id AND r.status = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: winner_not_registered' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO tournament_winners (tournament_id, category, place, user_id, entered_by)
  VALUES (p_tournament_id, v_category, v_place, p_user_id, p_entered_by)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- =============================================
-- REMOVE TOURNAMENT WINNER
-- Takes a result back so the right player can be entered. P0002 when the row
-- isn't there (or isn't this tournament's); P0001
-- 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' once the results are final.
-- =============================================
CREATE OR REPLACE FUNCTION remove_tournament_winner(
  p_tournament_id uuid,
  p_winner_id     uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament tournaments;
BEGIN
  SELECT * INTO v_tournament FROM tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % not found', p_tournament_id USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM tournament_winners w
    WHERE w.id = p_winner_id AND w.tournament_id = p_tournament_id
  ) THEN
    RAISE EXCEPTION 'tournament winner % not found', p_winner_id USING ERRCODE = 'P0002';
  END IF;

  IF (now() AT TIME ZONE v_tournament.timezone)::date > v_tournament.end_date + 30 THEN
    RAISE EXCEPTION 'TOURNAMENT_WINNER_NOT_ALLOWED: results_final' USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM tournament_winners WHERE id = p_winner_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION record_tournament_winner FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION remove_tournament_winner FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_tournament_winner TO service_role;
GRANT EXECUTE ON FUNCTION remove_tournament_winner TO service_role;

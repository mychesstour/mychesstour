-- =============================================================================
-- One refund email per payer and tournament (#1251)
--
-- The payer of a cancelled or moved tournament was emailed each time one of
-- their refunds settled or failed. They now get one summary, once every refund
-- queued for them there has finished, or once the first to finish has waited
-- p_max_wait for the others. After that they are only emailed about a refund
-- whose outcome has changed.
--
-- refund_notices is what makes that work: one row per CHIP refund and outcome
-- its payer has been told. claim_refund_summary adds them under a lock on the
-- refunds before the email is sent, so CHIP's webhook and the refund sweep
-- can't both send the same one.
--
-- A refund that only returns a second payment for the same entry
-- (duplicate_payment) keeps its own email and isn't part of a summary. Neither
-- is one made in the CHIP dashboard, which emails nobody but the admins. A
-- line whose money the bank already took back is left out unless its refund
-- had gone through.
-- =============================================================================

CREATE TYPE refund_outcome AS ENUM ('processing', 'completed', 'failed');

CREATE TABLE refund_notices (
  checkout_refund_id integer        NOT NULL,
  outcome            refund_outcome NOT NULL,
  sent_at            timestamptz    NOT NULL DEFAULT now(),

  CONSTRAINT refund_notices_pkey PRIMARY KEY (checkout_refund_id, outcome),
  CONSTRAINT refund_notices_checkout_refund_id_fkey FOREIGN KEY (checkout_refund_id)
    REFERENCES checkout_refunds(id) ON DELETE CASCADE
);

-- Server only, so RLS with no policies: clients see nothing.
ALTER TABLE refund_notices ENABLE ROW LEVEL SECURITY;

-- Refunds that finished before this were emailed one by one.
INSERT INTO refund_notices (checkout_refund_id, outcome, sent_at)
SELECT cr.id,
       CASE WHEN cr.processed_at IS NOT NULL THEN 'completed' ELSE 'failed' END::refund_outcome,
       COALESCE(cr.processed_at, cr.failed_at)
FROM checkout_refunds cr
WHERE (cr.processed_at IS NOT NULL OR cr.failed_at IS NOT NULL)
  AND EXISTS (
    SELECT 1 FROM refunds rf
    WHERE rf.checkout_refund_id = cr.id
      AND rf.reason IN ('tournament_cancelled', 'tournament_rescheduled')
  );

-- The lines of every refund whose payer hasn't been told it completed, and
-- whether they have been told its outcome so far.
CREATE FUNCTION refund_summary_lines()
RETURNS TABLE (
  payer_user_id      uuid,
  tournament_id      uuid,
  checkout_refund_id integer,
  refund_id          integer,
  outcome            refund_outcome,
  is_told            boolean,
  finished_at        timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.payer_user_id, a.tournament_id, cr.id, rf.id, now_at.outcome,
         EXISTS (
           SELECT 1 FROM refund_notices n
           WHERE n.checkout_refund_id = cr.id AND n.outcome = now_at.outcome
         ),
         COALESCE(cr.processed_at, cr.failed_at)
  FROM checkout_refunds cr
  CROSS JOIN LATERAL (
    SELECT CASE WHEN cr.processed_at IS NOT NULL THEN 'completed'
                WHEN cr.failed_at    IS NOT NULL THEN 'failed'
                ELSE 'processing' END::refund_outcome AS outcome
  ) now_at
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
  JOIN refunds rf          ON rf.checkout_refund_id = cr.id
  WHERE NOT EXISTS (
      SELECT 1 FROM refund_notices n
      WHERE n.checkout_refund_id = cr.id AND n.outcome = 'completed'
    )
    AND a.payer_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM refunds x
      WHERE x.checkout_refund_id = cr.id
        AND x.reason IN ('tournament_cancelled', 'tournament_rescheduled')
    )
    AND (cr.processed_at IS NOT NULL OR NOT is_payment_charged_back(rf.payment_id));
$$;

REVOKE EXECUTE ON FUNCTION refund_summary_lines() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION refund_summary_lines() TO service_role;

-- The payers and tournaments with a summary to send now, those kept waiting the
-- longest first: at least one refund has finished with an outcome they haven't
-- been told, and none is still unfinished, or p_max_wait has passed.
CREATE FUNCTION list_due_refund_summaries(p_max_wait interval)
RETURNS TABLE (
  payer_user_id uuid,
  tournament_id uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT l.payer_user_id, l.tournament_id
  FROM refund_summary_lines() l
  GROUP BY l.payer_user_id, l.tournament_id
  HAVING bool_or(l.outcome <> 'processing' AND NOT l.is_told)
     AND (   NOT bool_or(l.outcome = 'processing')
          OR min(l.finished_at) FILTER (WHERE NOT l.is_told) <= now() - p_max_wait)
  ORDER BY min(l.finished_at) FILTER (WHERE NOT l.is_told);
$$;

REVOKE EXECUTE ON FUNCTION list_due_refund_summaries(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION list_due_refund_summaries(interval) TO service_role;

-- Takes a payer's due summary for one tournament: records the notices and
-- returns the lines to email, or nothing when it isn't due (any more). A second
-- caller waits for the first and then finds nothing left.
CREATE FUNCTION claim_refund_summary(
  p_payer_user_id uuid,
  p_tournament_id uuid,
  p_max_wait      interval
)
RETURNS TABLE (
  refund_id integer,
  outcome   refund_outcome
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM 1
  FROM checkout_refunds cr
  JOIN checkout_attempts a ON a.id = cr.checkout_attempt_id
  WHERE a.payer_user_id = p_payer_user_id
    AND a.tournament_id = p_tournament_id
  ORDER BY cr.id
  FOR UPDATE OF cr;

  IF NOT EXISTS (
    SELECT 1 FROM list_due_refund_summaries(p_max_wait) d
    WHERE d.payer_user_id = p_payer_user_id AND d.tournament_id = p_tournament_id
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH news AS (
    SELECT l.checkout_refund_id, l.refund_id, l.outcome
    FROM refund_summary_lines() l
    WHERE l.payer_user_id = p_payer_user_id
      AND l.tournament_id = p_tournament_id
      AND NOT l.is_told
  ), marked AS (
    INSERT INTO refund_notices (checkout_refund_id, outcome)
    SELECT DISTINCT news.checkout_refund_id, news.outcome FROM news
  )
  SELECT news.refund_id, news.outcome FROM news ORDER BY news.refund_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_refund_summary(uuid, uuid, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_refund_summary(uuid, uuid, interval) TO service_role;

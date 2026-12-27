-- =============================================================================
-- ledger: views (#1119)
-- tournament_payout_summary: per tournament (and its organizing
-- organization), from the ledger (the money that moved, gateway_fee left
-- out) and payments (each line's commission split; a paid line is one whose
-- checkout attempt is paid). A refund or chargeback reverses its line's
-- whole split: the organizer gives back the net share, the platform its
-- commission. A chargeback_reversal undoes a chargeback. net_payout_cents
-- is what the organizer is still owed: negative once refunds or chargebacks
-- exceed what's left after payouts, paid down by adjustments. The prize
-- columns are gone. security_invoker, so callers see only the tournaments
-- their ledger and payments policies show them.
-- =============================================================================

CREATE VIEW tournament_payout_summary
WITH (security_invoker = true) AS
WITH lines AS (
  SELECT p.tournament_id,
         SUM(p.gross_amount_cents) AS gross,
         SUM(p.platform_fee_cents) AS fee,
         SUM(p.net_amount_cents)   AS net
  FROM payments p
  JOIN checkout_attempts a ON a.id = p.checkout_attempt_id
  WHERE a.status = 'paid'
  GROUP BY p.tournament_id
),
movements AS (
  SELECT
    l.tournament_id,
    SUM(CASE WHEN l.type = 'refund' THEN -l.amount_cents ELSE 0 END)     AS refunded,
    SUM(CASE WHEN l.type = 'refund' THEN p.platform_fee_cents ELSE 0 END) AS refunded_fee,
    SUM(CASE WHEN l.type = 'refund' THEN p.net_amount_cents ELSE 0 END)   AS net_refunded,
    SUM(CASE WHEN l.type IN ('chargeback', 'chargeback_reversal') THEN -l.amount_cents ELSE 0 END)
      AS charged_back,
    SUM(CASE l.type WHEN 'chargeback' THEN p.platform_fee_cents
                    WHEN 'chargeback_reversal' THEN -p.platform_fee_cents ELSE 0 END)
      AS charged_back_fee,
    SUM(CASE l.type WHEN 'chargeback' THEN p.net_amount_cents
                    WHEN 'chargeback_reversal' THEN -p.net_amount_cents ELSE 0 END)
      AS net_charged_back,
    SUM(CASE WHEN l.type = 'payout' THEN -l.amount_cents ELSE 0 END)     AS payouts,
    SUM(CASE WHEN l.type = 'adjustment' THEN l.amount_cents ELSE 0 END)  AS adjustments
  FROM ledger l
  LEFT JOIN payments p ON p.id = l.payment_id
  WHERE l.type <> 'gateway_fee'
  GROUP BY l.tournament_id
),
totals AS (
  SELECT
    t.id                                AS tournament_id,
    t.organization_id,
    COALESCE(ln.gross, 0)               AS total_registration_cents,
    COALESCE(ln.fee, 0)                 AS registration_fee_cents,
    COALESCE(ln.net, 0)                 AS net_registration_cents,
    COALESCE(m.refunded, 0)             AS total_refunded_cents,
    COALESCE(m.refunded_fee, 0)         AS refunded_fee_cents,
    COALESCE(m.net_refunded, 0)         AS net_refunded_cents,
    COALESCE(m.charged_back, 0)         AS total_charged_back_cents,
    COALESCE(m.charged_back_fee, 0)     AS charged_back_fee_cents,
    COALESCE(m.net_charged_back, 0)     AS net_charged_back_cents,
    COALESCE(m.payouts, 0)              AS total_payouts_cents,
    COALESCE(m.adjustments, 0)          AS total_adjustment_cents
  FROM tournaments t
  LEFT JOIN lines ln    ON ln.tournament_id = t.id
  LEFT JOIN movements m ON m.tournament_id = t.id
  WHERE ln.tournament_id IS NOT NULL OR m.tournament_id IS NOT NULL
)
SELECT
  tournament_id,
  organization_id,
  total_registration_cents,
  total_refunded_cents,
  total_payouts_cents,
  total_registration_cents - total_refunded_cents - total_charged_back_cents
    AS net_collected_cents,
  registration_fee_cents - refunded_fee_cents - charged_back_fee_cents
    AS effective_platform_fee_cents,
  net_registration_cents - net_refunded_cents - net_charged_back_cents
    AS net_revenue_cents,
  (net_registration_cents - net_refunded_cents - net_charged_back_cents)
    - total_payouts_cents + total_adjustment_cents AS net_payout_cents,
  total_charged_back_cents,
  total_adjustment_cents
FROM totals;

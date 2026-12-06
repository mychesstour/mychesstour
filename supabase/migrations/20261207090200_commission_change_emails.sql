-- =============================================================================
-- Commission change emails (#858, part of #850).
--
-- Every owner and admin of an approved organization is emailed when a
-- commission change is scheduled (commission-change.html) or cancelled
-- (commission-change-cancelled.html). Cloudflare Email Service has a daily
-- quota, so the emails are queued here and sent in batches: straight after the
-- admin's action commits, then by the daily cron for anything left over. A
-- row records that its email went out, so a retry never sends it twice.
--
--   commission_change_emails  one row per (change, kind, address). Filled by
--     the triggers below in the admin's own transaction, so a change that
--     commits always has its emails queued. Each address once, even for a
--     person in several organizations (unique on lower(email)).
--
--   queue_commission_change_emails  AFTER INSERT on commission_rates: a
--     'scheduled' row for every owner and admin of an approved, undeleted
--     organization. Rows with no created_by (the first 8% row, and test
--     fixtures written straight into the table) are not announced.
--
--   queue_commission_cancellation_emails  AFTER UPDATE when cancelled_at is
--     set: unsent 'scheduled' rows nobody has claimed are deleted, since
--     there's no point announcing a change that's been called off. Everyone
--     whose announcement went out, or is going out, gets a 'cancelled' row.
--
--   claim_commission_change_emails(limit)  claims up to `limit` unsent rows,
--     oldest first, and returns what each email needs: the new rate, the
--     rate in effect before the change, and when it takes effect. A claim
--     older than an hour is treated as abandoned and can be claimed again.
--     An announcement of a change that has since been cancelled is never
--     returned. The caller sets sent_at for each email that went out and
--     clears claimed_at for each that failed.
-- =============================================================================

CREATE TYPE commission_change_email_kind AS ENUM ('scheduled', 'cancelled');

CREATE TABLE commission_change_emails (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  change_id      uuid NOT NULL REFERENCES commission_rates(id) ON DELETE CASCADE,
  kind           commission_change_email_kind NOT NULL,
  user_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  email          varchar(255) NOT NULL,
  recipient_name varchar(255),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_at     timestamptz,
  sent_at        timestamptz
);

COMMENT ON TABLE commission_change_emails IS
  'Queue of commission change emails to organizers (#858). sent_at set = delivered; claimed_at set and sent_at NULL = being sent.';

CREATE UNIQUE INDEX commission_change_emails_once
  ON commission_change_emails (change_id, kind, lower(email));

CREATE INDEX idx_commission_change_emails_unsent
  ON commission_change_emails (created_at)
  WHERE sent_at IS NULL;

ALTER TABLE commission_change_emails ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Platform admins can view commission change emails"
ON commission_change_emails FOR SELECT
USING (has_global_permission(app_user_id(), 'platform.manage'));

CREATE FUNCTION queue_commission_change_emails()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.created_by IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO commission_change_emails (change_id, kind, user_id, email, recipient_name)
  SELECT DISTINCT ON (lower(u.email))
         NEW.id, 'scheduled', u.id, u.email, u.first_name
    FROM organization_memberships m
    JOIN roles r         ON r.id = m.role_id
    JOIN organizations o ON o.id = m.organization_id
    JOIN users u         ON u.id = m.user_id
   WHERE r.name IN ('owner', 'admin')
     AND o.approval_status = 'approved'
     AND o.deleted_at IS NULL
     AND u.deleted_at IS NULL
     AND u.email IS NOT NULL
   ORDER BY lower(u.email), u.id
  ON CONFLICT DO NOTHING;

  RETURN NULL;
END;
$$;

CREATE TRIGGER queue_change_emails AFTER INSERT ON commission_rates
  FOR EACH ROW EXECUTE FUNCTION queue_commission_change_emails();

CREATE FUNCTION queue_commission_cancellation_emails()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM commission_change_emails
   WHERE change_id = NEW.id
     AND kind = 'scheduled'
     AND sent_at IS NULL
     AND claimed_at IS NULL;

  INSERT INTO commission_change_emails (change_id, kind, user_id, email, recipient_name)
  SELECT change_id, 'cancelled', user_id, email, recipient_name
    FROM commission_change_emails
   WHERE change_id = NEW.id
     AND kind = 'scheduled'
  ON CONFLICT DO NOTHING;

  RETURN NULL;
END;
$$;

CREATE TRIGGER queue_cancellation_emails AFTER UPDATE OF cancelled_at ON commission_rates
  FOR EACH ROW
  WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL)
  EXECUTE FUNCTION queue_commission_cancellation_emails();

CREATE FUNCTION claim_commission_change_emails(p_limit integer)
RETURNS TABLE (
  id             uuid,
  kind           commission_change_email_kind,
  email          varchar(255),
  recipient_name varchar(255),
  change_id      uuid,
  rate           numeric,
  previous_rate  numeric,
  effective_at   timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'limit must be 1 or more' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT e.id
      FROM commission_change_emails e
      JOIN commission_rates c ON c.id = e.change_id
     WHERE e.sent_at IS NULL
       AND (e.claimed_at IS NULL OR e.claimed_at < now() - interval '1 hour')
       AND (e.kind = 'cancelled' OR c.cancelled_at IS NULL)
     ORDER BY e.created_at, e.id
     LIMIT p_limit
     FOR UPDATE OF e SKIP LOCKED
  ),
  claimed AS (
    UPDATE commission_change_emails e
       SET claimed_at = now()
      FROM due
     WHERE e.id = due.id
    RETURNING e.id, e.kind, e.email, e.recipient_name, e.change_id, e.created_at
  )
  SELECT cl.id, cl.kind, cl.email, cl.recipient_name, cl.change_id, c.rate,
         (SELECT p.rate
            FROM commission_rates p
           WHERE p.id <> c.id
             AND p.cancelled_at IS NULL
             AND p.created_at < c.created_at
             AND p.effective_at <= c.effective_at
           ORDER BY p.effective_at DESC, p.created_at DESC
           LIMIT 1),
         c.effective_at
    FROM claimed cl
    JOIN commission_rates c ON c.id = cl.change_id
   ORDER BY cl.created_at, cl.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_commission_change_emails(integer) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION claim_commission_change_emails(integer) TO service_role;

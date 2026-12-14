-- =============================================
-- GENERATED users.email_canonical (#1001)
-- =============================================
-- email_canonical, the mailbox an address delivers to (#286), was written by
-- the set_email_canonical trigger and checked by chk_users_email_canonical.
-- canonical_email() is IMMUTABLE, so Postgres can derive the column itself:
-- it is now GENERATED ALWAYS ... STORED, and a write to it is refused
-- (SQLSTATE 428C9). idx_users_email_canonical_active is recreated on the new
-- column.
--
-- The trigger keeps the other half of its job, lower-casing email before the
-- row is stored (chk_users_email_lower backs it), and is renamed to say so.
--
-- canonical_email() can't be dropped while the column uses it. Replacing its
-- body doesn't recompute stored values: a change to the rule needs
-- `UPDATE users SET email = email` afterwards.
-- =============================================

DROP TRIGGER set_email_canonical ON users;
DROP FUNCTION set_users_email_canonical();

ALTER TABLE users
  DROP CONSTRAINT chk_users_email_canonical,
  DROP COLUMN email_canonical;

ALTER TABLE users
  ADD COLUMN email_canonical varchar(255)
    GENERATED ALWAYS AS (canonical_email(email)) STORED;

CREATE UNIQUE INDEX idx_users_email_canonical_active
  ON users (email_canonical)
  WHERE deleted_at IS NULL;

-- Lower-cases users.email on every write, so the address is stored the way
-- mail is sent and the way signup compares it.
CREATE FUNCTION lower_users_email()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.email := lower(NEW.email);
  RETURN NEW;
END;
$$;

CREATE TRIGGER lower_email
  BEFORE INSERT OR UPDATE OF email ON users
  FOR EACH ROW EXECUTE FUNCTION lower_users_email();

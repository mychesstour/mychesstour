-- =============================================================================
-- account_deletion_emails (#1052)
-- The emails waiting to tell a user that their account deletion started or was
-- cancelled. Support starts a deletion in SQL (docs/wiki/account-deletion.md),
-- and signing in cancels one from a trigger on auth.users (0010), so the app sees
-- neither happen. Both leave a row here, and the app takes the row and sends the
-- email: right after a sign-in, or in an hourly job (/api/v1/cron/account-emails).
--
-- One row per user, holding the latest step: someone who signs in before the
-- first email went out only hears that the deletion was cancelled. The third
-- email, once the account is gone, is sent by the purge itself, because the
-- address is deleted with the account.
-- =============================================================================

CREATE TYPE account_deletion_step AS ENUM ('requested', 'cancelled');

CREATE TABLE account_deletion_emails (
  user_id             uuid                  NOT NULL,
  step                account_deletion_step NOT NULL,
  helper_access_ended boolean               NOT NULL DEFAULT false,
  created_at          timestamptz           NOT NULL DEFAULT now(),

  CONSTRAINT account_deletion_emails_pkey PRIMARY KEY (user_id),
  CONSTRAINT account_deletion_emails_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT chk_account_deletion_emails_helper_on_request
    CHECK (step = 'requested' OR NOT helper_access_ended)
);

-- =============================================================================
-- organization_bank_accounts (#1097)
-- Where an organization's payouts go. The holder name CHIP Send gets from the
-- bank is matched against the registered_name on the organization's approved
-- application (#374); a mismatch waits for admin review (name_mismatch).
-- Appended, never overwritten: each submission is a new row and deactivates
-- the previous one (set_organization_bank_account), so a payout always shows
-- which details it was sent to. Full account numbers are kept only for the
-- current account: a replaced row is deleted if no payout points at it, and
-- otherwise masked to '****' and its last four digits (redacted_at).
-- The id is also the CHIP Send reference.
-- =============================================================================

CREATE TYPE bank_account_status AS ENUM ('pending', 'verified', 'rejected', 'name_mismatch');

CREATE TABLE organization_bank_accounts (
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL,
  bank_name             varchar(100) NOT NULL,
  bank_code             varchar(11) NOT NULL,
  account_holder        varchar(255) NOT NULL,
  account_number        varchar(50) NOT NULL,
  status                bank_account_status NOT NULL DEFAULT 'pending',
  is_active             boolean NOT NULL DEFAULT true,
  gateway_bank_account_id  bigint,
  checked_at            timestamptz,
  rejection_reason      text,
  gateway_bank_holder_name varchar(255),
  reviewed_by           uuid,
  reviewed_at           timestamptz,
  review_note           text,
  redacted_at           timestamptz,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT organization_bank_accounts_pkey PRIMARY KEY (id),
  CONSTRAINT organization_bank_accounts_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT organization_bank_accounts_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT organization_bank_accounts_reviewed_by_fkey FOREIGN KEY (reviewed_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_organization_bank_accounts_account_number_digits
    CHECK (CASE WHEN redacted_at IS NULL THEN account_number ~ '^[0-9]{5,20}$'
                ELSE (account_number ~ '^\*{4}[0-9]{4}$') AND NOT is_active END),
  CONSTRAINT chk_organization_bank_accounts_bank_code_format
    CHECK (bank_code ~ '^[A-Z0-9]{8}([A-Z0-9]{3})?$'),
  CONSTRAINT chk_organization_bank_accounts_review_shape
    CHECK ((reviewed_at IS NULL) = (review_note IS NULL)),
  CONSTRAINT chk_organization_bank_accounts_reviewed_by
    CHECK ((reviewed_by IS NULL) OR (reviewed_at IS NOT NULL)),
  CONSTRAINT chk_organization_bank_accounts_rejection_reason
    CHECK ((status = 'rejected') = (rejection_reason IS NOT NULL)),
  CONSTRAINT chk_organization_bank_accounts_checked_at
    CHECK ((status = 'pending') = (checked_at IS NULL))
);

-- The target of the same-recipient foreign key from payouts.
CREATE UNIQUE INDEX uq_organization_bank_accounts_id_organization
  ON organization_bank_accounts (id, organization_id);
-- One current account per organization.
CREATE UNIQUE INDEX uq_organization_bank_accounts_active
  ON organization_bank_accounts (organization_id)
  WHERE is_active;
-- Two organizations can't be paid into the same account; an organization can
-- go back to an account it used before.
CREATE UNIQUE INDEX uq_organization_bank_accounts_destination
  ON organization_bank_accounts (bank_code, account_number)
  WHERE is_active;

-- =============================================================================
-- organization_bank_accounts: functions (#1097)
-- set_organization_bank_account calls assert_org_permission, which comes with
-- organization_staff (#1099); PL/pgSQL resolves it when it runs.
-- =============================================================================

-- The only write path for an organization's payout account. Changing payout
-- details must force a new check, so this supersedes rather than updates: the
-- active row is deactivated and a fresh 'pending' row inserted, in one
-- transaction under a lock on the organization row, so
-- uq_organization_bank_accounts_active never sees two active rows.
--
-- The superseded row then loses its full account number: it is deleted when
-- no payout points at it, and otherwise masked to '****' and its last four
-- digits (redacted_at). payouts restricts the delete of a row it points at,
-- so the delete is tried first and a foreign key refusal turns it into the
-- mask.
--
-- A re-save that changes nothing is a no-op, returning {"changed": false}
-- and the existing row, when the active row is
--   'verified'       re-inserting would throw away a completed check;
--   'pending'        its id is the CHIP Send reference of a registration in
--                    flight; superseding it orphans that attempt;
--   'name_mismatch'  it waits for an admin, who would lose the case.
-- 'rejected' deliberately doesn't qualify: an unchanged re-save there is an
-- organizer retrying after fixing something at their bank, and they need a
-- new row (and so a new CHIP reference) to retry against.
--
-- A uq_organization_bank_accounts_destination collision raises 23505
-- uncaught, on purpose: "this account is already another organization's
-- payout destination" is a 409 for the caller, not a failure here.
CREATE FUNCTION set_organization_bank_account(
  p_org_id         uuid,
  p_bank_code      varchar(11),
  p_bank_name      varchar(100),
  p_account_holder varchar(255),
  p_account_number varchar(50),
  p_actor_id       uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current organization_bank_accounts;
  v_row     organization_bank_accounts;
  v_changed boolean := true;
BEGIN
  PERFORM 1 FROM organizations
    WHERE id = p_org_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'organization % not found', p_org_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM assert_org_permission(p_actor_id, p_org_id, 'bank_account.replace');

  SELECT * INTO v_current
    FROM organization_bank_accounts
    WHERE organization_id = p_org_id AND is_active;

  IF FOUND
     AND v_current.bank_code      = p_bank_code
     AND v_current.bank_name      = p_bank_name
     AND v_current.account_holder = p_account_holder
     AND v_current.account_number = p_account_number
     AND v_current.status <> 'rejected'
  THEN
    v_changed := false;
    v_row     := v_current;
  ELSE
    IF v_current.id IS NOT NULL THEN
      UPDATE organization_bank_accounts
        SET is_active = false
        WHERE id = v_current.id;

      BEGIN
        DELETE FROM organization_bank_accounts WHERE id = v_current.id;
      EXCEPTION WHEN foreign_key_violation THEN
        UPDATE organization_bank_accounts
          SET account_number = '****' || right(account_number, 4),
              redacted_at    = now()
          WHERE id = v_current.id;
      END;
    END IF;

    INSERT INTO organization_bank_accounts (
      organization_id, bank_name, bank_code, account_holder, account_number, created_by
    ) VALUES (
      p_org_id, p_bank_name, p_bank_code, p_account_holder, p_account_number, p_actor_id
    )
    RETURNING * INTO v_row;
  END IF;

  -- Masked, like every other surface that touches this value: the full
  -- account number doesn't leave the table.
  RETURN jsonb_build_object(
    'changed',              v_changed,
    'id',                   v_row.id,
    'bank_name',            v_row.bank_name,
    'bank_code',            v_row.bank_code,
    'account_holder',       v_row.account_holder,
    'account_number_last4', right(v_row.account_number, 4),
    'status',               v_row.status,
    'rejection_reason',     v_row.rejection_reason,
    'checked_at',           v_row.checked_at
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION set_organization_bank_account(uuid, varchar, varchar, varchar, varchar, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION set_organization_bank_account(uuid, varchar, varchar, varchar, varchar, uuid) TO service_role;
-- Keeps CHIP's id for a bank account and marks its verification fee pending in
-- one step, so the account can't be replaced, and its row deleted, before the
-- price is read (#1283). A verdict that arrives first does the same
-- (settle_bank_account_verification).
CREATE FUNCTION record_bank_account_registration(
  p_bank_account_id         uuid,
  p_gateway_bank_account_id bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE organization_bank_accounts
  SET gateway_bank_account_id = p_gateway_bank_account_id
  WHERE id = p_bank_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  PERFORM record_gateway_fee(NULL, p_organization_bank_account_id => p_bank_account_id,
                             p_gateway_bank_account_id => p_gateway_bank_account_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION record_bank_account_registration(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_bank_account_registration(uuid, bigint) TO service_role;

-- Records CHIP Send's verdict on a registered payout account (#519). Called
-- by two paths that must agree: the registration route, when CHIP answers at
-- once, and the CHIP Send webhook. Either may arrive first, or both, or the
-- webhook twice, so the row is locked and a verdict is never overwritten:
--   - no such row (it was replaced and deleted), or the row is no longer
--     active: a late verdict, ignored ({"already_processed": true});
--   - a row no longer 'pending' is settled: no-op, except that a holder name
--     it was settled without is kept, and a 'name_mismatch' still waiting
--     for review, settled without a name, takes a fresh verdict that has one.
--   p_verified = true  → 'verified', or 'name_mismatch' when p_name_matched
--                        is false (#374): the bank's holder name isn't who
--                        the money is for, so an admin reviews it;
--   p_verified = false → 'rejected' with p_reason (or a generic reason; the
--                        organizer sees it, so it is never blank).
-- checked_at is stamped with every verdict. p_gateway_bank_account_id is
-- recorded when given and never cleared by a NULL. Takes no actor: the
-- webhook has none.
-- A verdict for a registration we hadn't recorded marks its fee pending
-- (record_bank_account_registration).
CREATE FUNCTION settle_bank_account_verification(
  p_bank_account_id         uuid,
  p_gateway_bank_account_id bigint,
  p_verified                boolean,
  p_reason                  text    DEFAULT NULL,
  p_bank_holder_name        text    DEFAULT NULL,
  p_name_matched            boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_default_reason CONSTANT text := 'The bank could not verify these account details.';
  v_row        organization_bank_accounts;
  v_new_name   varchar(255) := left(NULLIF(btrim(p_bank_holder_name), ''), 255);
  v_reason     text := COALESCE(NULLIF(btrim(p_reason), ''), c_default_reason);
  v_new_status bank_account_status;
BEGIN
  SELECT * INTO v_row
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;

  IF NOT FOUND OR NOT v_row.is_active THEN
    RETURN jsonb_build_object(
      'bank_account_id',   p_bank_account_id,
      'organization_id',   v_row.organization_id,
      'already_processed', true,
      'verified',          v_row.status IS NOT DISTINCT FROM 'verified',
      'status',            v_row.status,
      'is_active',         false
    );
  END IF;

  IF NOT (
    v_row.status = 'pending'
    OR (v_row.status = 'name_mismatch' AND v_row.gateway_bank_holder_name IS NULL
        AND v_row.reviewed_at IS NULL AND p_verified AND v_new_name IS NOT NULL)
  ) THEN
    IF v_row.gateway_bank_holder_name IS NULL AND v_new_name IS NOT NULL THEN
      UPDATE organization_bank_accounts
        SET gateway_bank_holder_name = v_new_name
        WHERE id = p_bank_account_id;
    END IF;

    RETURN jsonb_build_object(
      'bank_account_id',   p_bank_account_id,
      'organization_id',   v_row.organization_id,
      'already_processed', true,
      'verified',          v_row.status = 'verified',
      'status',            v_row.status,
      'is_active',         true
    );
  END IF;

  v_new_status := CASE
    WHEN NOT p_verified THEN 'rejected'
    WHEN p_name_matched THEN 'verified'
    ELSE 'name_mismatch'
  END::bank_account_status;

  UPDATE organization_bank_accounts
    SET status                   = v_new_status,
        checked_at               = now(),
        rejection_reason         = CASE WHEN v_new_status = 'rejected' THEN v_reason END,
        gateway_bank_holder_name = COALESCE(v_new_name, gateway_bank_holder_name),
        gateway_bank_account_id  = COALESCE(p_gateway_bank_account_id, gateway_bank_account_id)
    WHERE id = p_bank_account_id;

  IF p_gateway_bank_account_id <> v_row.gateway_bank_account_id
     OR (p_gateway_bank_account_id IS NOT NULL AND v_row.gateway_bank_account_id IS NULL) THEN
    PERFORM record_gateway_fee(NULL, p_organization_bank_account_id => p_bank_account_id,
                               p_gateway_bank_account_id => p_gateway_bank_account_id);
  END IF;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'organization_id',   v_row.organization_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         true
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION settle_bank_account_verification(uuid, bigint, boolean, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION settle_bank_account_verification(uuid, bigint, boolean, text, text, boolean) TO service_role;

-- An admin confirms a 'name_mismatch' account ('verified') or rejects it
-- ('rejected'), with a note either way (#374). Who decided and why stays on
-- the row (reviewed_by / _at / review_note) and in its audit trail. Only the
-- active row can be reviewed (#704): every payout check reads the active row
-- only. A superseded row keeps 'name_mismatch': that is what CHIP said.
-- Refuses with:
--   42501            the reviewer lacks platform.bank_account.review
--   22023            an action other than 'confirm' or 'reject'
--   NOTE_REQUIRED    (P0001) a blank note
--   P0002            no such bank account
--   NOT_UNDER_REVIEW (P0001) the account isn't 'name_mismatch'
--   SUPERSEDED       (P0001) the organization has replaced the account since
CREATE FUNCTION review_bank_account_name(
  p_bank_account_id uuid,
  p_reviewer_id     uuid,
  p_action          text,
  p_note            text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row        organization_bank_accounts;
  v_note       text := NULLIF(btrim(p_note), '');
  v_new_status bank_account_status;
BEGIN
  PERFORM assert_global_permission(p_reviewer_id, 'platform.bank_account.review');
  IF p_action IS NULL OR p_action NOT IN ('confirm', 'reject') THEN
    RAISE EXCEPTION 'action must be confirm or reject, got %', p_action USING ERRCODE = '22023';
  END IF;
  IF v_note IS NULL THEN
    RAISE EXCEPTION 'NOTE_REQUIRED: say why the account is confirmed or rejected'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_row
    FROM organization_bank_accounts
    WHERE id = p_bank_account_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank account % not found', p_bank_account_id USING ERRCODE = 'P0002';
  END IF;

  IF v_row.status <> 'name_mismatch' THEN
    RAISE EXCEPTION 'NOT_UNDER_REVIEW: this account is %, not awaiting a name review', v_row.status
      USING ERRCODE = 'P0001';
  END IF;
  IF NOT v_row.is_active THEN
    RAISE EXCEPTION 'SUPERSEDED: the organization has replaced this account since'
      USING ERRCODE = 'P0001';
  END IF;

  v_new_status := CASE p_action WHEN 'confirm' THEN 'verified' ELSE 'rejected' END::bank_account_status;

  UPDATE organization_bank_accounts
    SET status           = v_new_status,
        rejection_reason = CASE WHEN v_new_status = 'rejected' THEN v_note END,
        reviewed_by      = p_reviewer_id,
        reviewed_at      = now(),
        review_note      = v_note
    WHERE id = p_bank_account_id;

  RETURN jsonb_build_object(
    'bank_account_id',   p_bank_account_id,
    'organization_id',   v_row.organization_id,
    'already_processed', false,
    'verified',          v_new_status = 'verified',
    'status',            v_new_status,
    'is_active',         true
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION review_bank_account_name(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION review_bank_account_name(uuid, uuid, text, text) TO service_role;

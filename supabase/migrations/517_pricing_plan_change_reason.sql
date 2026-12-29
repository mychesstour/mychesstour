-- =============================================================================
-- Why an organization's pricing plan was changed (#1063)
-- =============================================================================

-- NULL on the row the approval writes, whose reason is the application, and on
-- rows from before this column.
ALTER TABLE organization_pricing_plans
  ADD COLUMN reason text,
  ADD CONSTRAINT chk_organization_pricing_plans_reason CHECK (btrim(reason) <> '');

-- The reason is a note between platform admins, and the organization's own
-- staff can read its rows. The admin page reads it as the service role.
REVOKE SELECT ON organization_pricing_plans FROM anon, authenticated;
GRANT SELECT (id, organization_id, plan, created_at)
  ON organization_pricing_plans TO anon, authenticated;

-- As in 243, and the change needs a reason, which is stored with it. Dropped
-- rather than replaced: a new parameter would make a second function beside
-- the old one. Nothing called it yet.
DROP FUNCTION set_organization_pricing_plan(uuid, uuid, pricing_plan);

CREATE FUNCTION set_organization_pricing_plan(
  p_admin_id        uuid,
  p_organization_id uuid,
  p_plan            pricing_plan,
  p_reason          text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_current pricing_plan;
  v_reason  text := btrim(p_reason);
BEGIN
  PERFORM assert_global_permission(p_admin_id, 'platform.org_pricing_plan.update');

  IF p_plan IS NULL THEN
    RAISE EXCEPTION 'INVALID_PRICING_PLAN: a plan is required' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(v_reason, '') = '' THEN
    RAISE EXCEPTION 'INVALID_PRICING_PLAN: a reason is required' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM organizations
   WHERE id = p_organization_id
     AND approved_at IS NOT NULL
     AND deleted_at IS NULL
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORGANIZATION_NOT_FOUND: no approved organization %', p_organization_id
      USING ERRCODE = 'P0002';
  END IF;

  SELECT plan INTO v_current
  FROM organization_pricing_plans
  WHERE organization_id = p_organization_id
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  IF v_current IS NOT DISTINCT FROM p_plan THEN
    RETURN jsonb_build_object('organization_id', p_organization_id, 'plan', p_plan, 'changed', false);
  END IF;

  INSERT INTO organization_pricing_plans (organization_id, plan, reason)
  VALUES (p_organization_id, p_plan, v_reason);

  RETURN jsonb_build_object(
    'organization_id', p_organization_id,
    'plan', p_plan,
    'previous_plan', v_current,
    'changed', true
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION set_organization_pricing_plan(uuid, uuid, pricing_plan, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION set_organization_pricing_plan(uuid, uuid, pricing_plan, text) TO service_role;

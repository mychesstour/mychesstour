-- =============================================================================
-- organization_pricing_plans (#1096)
-- Which pricing plan an organization is on, and the plans it was on before
-- (#1058). Append-only (guard_append_only, 0048): the latest row is the
-- current plan, and every approved organization has at least one.
-- review_organization_application (#1099) writes the first row with the
-- approval; set_organization_pricing_plan changes it afterwards. A change
-- applies only to tournaments published after it: a tournament's commission
-- terms are fixed from the organization's latest row created at or before
-- its published_at. Kept off organizations, which is publicly readable.
--
-- reason is why a platform admin changed the plan (#1063). NULL on the row the
-- approval writes, whose reason is the application.
-- =============================================================================

CREATE TYPE pricing_plan AS ENUM ('standard', 'sports_body');

CREATE TABLE organization_pricing_plans (
  id              integer GENERATED ALWAYS AS IDENTITY,
  organization_id uuid NOT NULL,
  plan            pricing_plan NOT NULL,
  reason          text,
  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT organization_pricing_plans_pkey PRIMARY KEY (id),
  CONSTRAINT organization_pricing_plans_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT chk_organization_pricing_plans_reason CHECK (btrim(reason) <> '')
);

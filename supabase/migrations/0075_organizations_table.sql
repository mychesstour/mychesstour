-- =============================================================================
-- organizations (#1092)
-- An organizing body (sports body, company, society, institution or
-- independent organizer) that runs tournaments. Approved organizations are
-- publicly readable, so nothing private is stored here. approved_at replaces
-- approval_status: an application is pending until the approve function sets
-- it (with the slug), and a rejected one is recorded in
-- organization_applications. The slug is the public URL identity
-- (/organizations/<slug>), kept when the name changes and kept by a
-- soft-deleted organization, so an old link never leads somewhere else.
-- =============================================================================

CREATE TABLE organizations (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        varchar(255) NOT NULL,
  slug        varchar(255),
  description text,
  avatar_path varchar(255),
  links       jsonb,
  email       varchar(255),
  phone       varchar(16),
  approved_at timestamptz,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,

  CONSTRAINT organizations_pkey PRIMARY KEY (id),
  CONSTRAINT organizations_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_organizations_approved_slug CHECK ((approved_at IS NULL) = (slug IS NULL)),
  -- 'apply' is taken by the /organizations/apply page.
  CONSTRAINT chk_organizations_slug_format
    CHECK ((slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$') AND (slug <> 'apply')),
  CONSTRAINT chk_organizations_links_array CHECK (jsonb_typeof(links) = 'array'),
  CONSTRAINT chk_organizations_phone_e164 CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT chk_organizations_avatar_path_own_folder
    CHECK ((avatar_path IS NULL) OR (avatar_path ~ (('^organizations/' || id) || '/[^/]+$')))
);

-- A name is unique (case-insensitive) among approved, active organizations;
-- pending applications may share one.
CREATE UNIQUE INDEX uq_organizations_name_active
  ON organizations (lower(name))
  WHERE (deleted_at IS NULL) AND (approved_at IS NOT NULL);
CREATE UNIQUE INDEX uq_organizations_slug ON organizations (slug);

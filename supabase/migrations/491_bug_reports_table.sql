-- =============================================================================
-- bug_reports (#1121)
-- In-app bug reports (#616): the private half of a public GitHub issue,
-- saved before GitHub is called. The route writes it with the service role;
-- filing_error keeps why filing failed, for support to file it by hand.
-- =============================================================================

CREATE TABLE bug_reports (
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id             uuid,
  description         text NOT NULL,
  details             text,
  github_issue_number integer,
  filed_at            timestamptz,
  filing_error        text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  path                text,
  viewport            text,
  user_agent          text,
  app_version         text,
  sentry_event_id     text,

  CONSTRAINT bug_reports_pkey PRIMARY KEY (id),
  CONSTRAINT bug_reports_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_bug_reports_description CHECK (description ~ '[^[:space:]]'),
  CONSTRAINT chk_bug_reports_filed CHECK ((github_issue_number IS NULL) = (filed_at IS NULL)),
  CONSTRAINT chk_bug_reports_filing_error CHECK ((filing_error IS NULL) OR (github_issue_number IS NULL))
);

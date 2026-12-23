-- =============================================================================
-- national_ratings: views (#1081)
-- The latest month of national_ratings per (country, id); was
-- current_mcf_ratings. security_invoker, so the caller's RLS applies.
-- =============================================================================

CREATE VIEW current_national_ratings WITH (security_invoker = true) AS
  SELECT DISTINCT ON (country, id) *
  FROM national_ratings
  ORDER BY country, id, month DESC;

-- =============================================================================
-- fide_ratings: views (#1079)
-- The latest month of fide_ratings per FIDE id. security_invoker, so the
-- caller's RLS on fide_ratings applies.
-- =============================================================================

CREATE VIEW current_fide_ratings WITH (security_invoker = true) AS
  SELECT DISTINCT ON (id) *
  FROM fide_ratings
  ORDER BY id, month DESC;

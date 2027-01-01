-- =============================================================================
-- terms_acceptances: RLS and policies (#1084)
-- Its one policy, "Players and those acting for them can view their Terms
-- acceptances", calls can_act_for, so it comes with guardianships (0060).
-- =============================================================================

ALTER TABLE terms_acceptances ENABLE ROW LEVEL SECURITY;

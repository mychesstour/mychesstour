-- =============================================================================
-- Drop the duplicate timestamps on payouts and prize awards (#990, from the
-- second #861 review).
--
-- payouts.requested_at and prize_awards.entered_at each defaulted to now()
-- beside created_at, and no insert set either one, so every pair held the same
-- instant. created_at stays, as on every other table; requested_by and
-- entered_by stay. The review CHECKs and the queue indexes move to created_at.
-- tournament_winners.entered_at is not a duplicate (that table has no
-- created_at) and stays.
-- =============================================================================

ALTER TABLE payouts DROP CONSTRAINT chk_payout_reviewed_at;
DROP INDEX idx_payouts_pending_review;
ALTER TABLE payouts DROP COLUMN requested_at;
ALTER TABLE payouts
  ADD CONSTRAINT chk_payout_reviewed_at CHECK (reviewed_at IS NULL OR reviewed_at >= created_at);
CREATE INDEX idx_payouts_pending_review ON payouts (created_at) WHERE approval = 'pending';

ALTER TABLE prize_awards DROP CONSTRAINT chk_prize_award_reviewed_at;
DROP INDEX idx_prize_awards_tournament;
DROP INDEX idx_prize_awards_pending_review;
ALTER TABLE prize_awards DROP COLUMN entered_at;
ALTER TABLE prize_awards
  ADD CONSTRAINT chk_prize_award_reviewed_at CHECK (reviewed_at IS NULL OR reviewed_at >= created_at);
CREATE INDEX idx_prize_awards_tournament     ON prize_awards (tournament_id, created_at);
CREATE INDEX idx_prize_awards_pending_review ON prize_awards (created_at) WHERE approval = 'pending';

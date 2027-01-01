-- =============================================================================
-- winner_entry_reminders: RLS (#1120)
-- Every column is private and only the payout cron reads or writes it
-- (through claim_winner_entry_reminders), so RLS with no policies: clients
-- see nothing.
-- =============================================================================

ALTER TABLE winner_entry_reminders ENABLE ROW LEVEL SECURITY;

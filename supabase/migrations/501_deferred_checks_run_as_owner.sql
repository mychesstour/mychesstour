-- =============================================================================
-- Checks made at commit run as their owner
-- =============================================================================

-- A deferred constraint trigger fires at COMMIT, after the SECURITY DEFINER
-- function that wrote the row has returned, so a plain function runs as the
-- role that commits. Supabase Auth commits signups and account deletions as
-- supabase_auth_admin, which can't read our tables: every signup failed with
-- "permission denied for table players" in check_player_has_details. A client
-- role would fail the same way, or have RLS hide the rows being checked.
--
-- As SECURITY DEFINER, each check sees every row whoever commits. They return
-- trigger, so nobody can call them directly, they pin search_path, and EXECUTE
-- is already revoked from the client roles. function_privileges.sql P7 fails if
-- a new deferred check isn't SECURITY DEFINER.
ALTER FUNCTION check_player_has_details() SECURITY DEFINER;
ALTER FUNCTION check_organization_single_owner() SECURITY DEFINER;
ALTER FUNCTION check_tournament_has_details() SECURITY DEFINER;
ALTER FUNCTION check_tournament_details_state() SECURITY DEFINER;
ALTER FUNCTION check_tournament_entry_fees() SECURITY DEFINER;
ALTER FUNCTION check_tournament_entry_fee_periods() SECURITY DEFINER;
ALTER FUNCTION check_tournament_schedule_dates() SECURITY DEFINER;
ALTER FUNCTION check_tournament_deadline_before_schedule() SECURITY DEFINER;
ALTER FUNCTION check_refund_booked() SECURITY DEFINER;
ALTER FUNCTION check_payout_booked() SECURITY DEFINER;

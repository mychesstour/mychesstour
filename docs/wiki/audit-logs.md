# Audit logs: retention and pruning

`audit_logs` holds a snapshot of every insert, update and delete on the audited
tables (`audit_trigger_func`, one `audit_trail` trigger per table), with the
actor and request context. This page covers what's redacted on the way in,
how long rows are kept and how they're removed (#507). What happens to a deleted
account's history is described in [account-deletion.md](./account-deletion.md).

## Redaction

`redact_audit_snapshot()` (`213_audit_logs_functions.sql`) masks sensitive
columns before the snapshot is written: enough to answer "did this change?",
never enough to rebuild the value (#516, #518, #503).

| Table                        | Columns                             | Kept                                               |
| ---------------------------- | ----------------------------------- | -------------------------------------------------- |
| `organization_bank_accounts` | `account_number`                    | Last 4 characters (`redact_jsonb_columns`)         |
| `player_bank_accounts`       | `account_number`                    | Last 4 characters                                  |
| `organization_invitations`   | `token_hash`                        | Last 4 characters (#470)                           |
| `player_profiles`            | `oku_document_path`                 | The file extension only (`redact_jsonb_filenames`) |
| `organization_documents`     | `storage_path`, `original_filename` | The file extension only                            |

Filenames keep only an accepted extension (png, jpg, jpeg, webp, pdf), because
the last 4 characters of a name with no extension can be the end of an IC
number. **A new sensitive column must be added to `redact_audit_snapshot()` in
the same PR that adds it.** Tests: `supabase/tests/audit_redaction.sql`.

`date_of_birth`, `gender`, `oku_status`, `nationality` and `fide_id` are kept on
purpose: an eligibility dispute ("I was entered in the wrong age band") turns on
them. They go when the account is deleted instead
(`anonymise_user_audit_logs`, [account-deletion.md](./account-deletion.md)).

Who made a change comes from `withAuditContext` / `runWithAuditContext`
(`src/services/supabase/audit-context.ts`, #470): the server sends
`x-audit-actor` and `x-audit-context` on every service-role request inside one,
and the trigger trusts them only on a service-role request. SQL run by hand can
set `app.audit_actor` / `app.audit_context`. Tests:
`supabase/tests/audit_attribution.sql`.

## Retention

The policy is `audit_log_retention()` in
`supabase/migrations/213_audit_logs_functions.sql`. This table
describes it, and the Privacy Policy (the current version's
`src/components/legal/versions/privacy/<version>/PrivacyEn.tsx` and
`PrivacyMs.tsx`, shown on `/privacy` and in the signup modal) publishes it. A
change touches all of them, plus a new migration.

| Audited table                                                                                                                                                                                                                                                                | Kept                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `payments`, `refunds`, `payouts`, `prize_awards`, `prize_fundings`, `organization_bank_accounts`, `player_bank_accounts`, `organization_registered_names`, `organization_document_holds`, `tournament_reschedule_choices`, `tournaments`, `tournament_cancellation_requests` | Never pruned (7 years)                             |
| `registrations` that were ever paid, confirmed or forfeited                                                                                                                                                                                                                  | Never pruned (7 years)                             |
| `registrations` never paid (abandoned, failed or expired checkouts)                                                                                                                                                                                                          | 30 days after the tournament's registration closes |
| `users`, `player_profiles`, `organizations`, `organization_memberships`, `organization_documents`, `organization_invitations`, `user_global_roles`                                                                                                                           | 1 year                                             |

- **Never pruned** covers the financial records and the evidence for them: the
  bank account a payout went to, the entry fee and prizes a player paid for,
  and the cancellation behind a refund. The 7-year obligation (Income Tax Act)
  applies to them. Since #962 that includes the registered names a bank
  account is matched against, the holds that stop the document purge, and
  each player's reschedule answer (keep or refund), so switching an answer
  keeps the earlier one. Names and holds are keyed by `organization_id`,
  choices by `registration_id`. These rows aren't scoped to the organization,
  so only platform admins read them: a hold's reason is an internal note. Disposal after 7 years isn't automated; it'll be a separate
  job when the first rows reach that age.
- A table not in `audit_log_retention()` is never pruned. A newly audited table
  is kept until someone adds it to the policy. Audited today but not in the
  policy, so kept indefinitely: `checkout_attempts`, `guardianships`,
  `helper_invitations`, `commission_rates`, `tournament_winners`,
  `prize_returns`, `tournament_reschedule_requests` and
  `tournament_schedule_items`.
- A registration's rows qualify for the 30-day rule only while the registration
  exists, isn't `confirmed` or `forfeited`, and has no `paid` payment, and only
  once its tournament closed registration
  (`COALESCE(registration_closed_at, registration_deadline)`) more than 30 days
  ago. Before the close an unpaid registration isn't dead: checkout reuses a
  failed or cancelled row for the same player (`start_checkout`), so
  someone who abandons on day 0 can pay on day 40 and keep their whole history.
- After the close, a `paid` result can still arrive only for a purchase paid
  before `due_strict` expired it whose webhooks were all lost (CHIP stops
  retrying after 36h26m), reconciled later from the return page. The pruner
  locks the registration rows it deletes for (`FOR UPDATE … SKIP LOCKED`), so
  a settlement in flight is skipped, and once it commits the registration is
  confirmed and no longer eligible. `supabase/tests/audit_log_retention_race.sql`
  runs the two in separate sessions.

## Volume

Measured on a scratch database (2026-11-23), one paid single-player checkout
writes **4 rows, about 3.8 KB of heap** (before indexes): the registration and
payment inserts, then the payment and registration updates at settlement. An
abandoned checkout writes 3 (two inserts and the expiry update), which go 30
days after the tournament's registration closes.

Pointing a new registration at its first payment attempt
(`registrations.current_payment_id`) used to write a fifth row, about 0.9 KB,
that repeated what the payment's insert already records. `audit_trigger_func`
now skips a `registrations` update whose snapshots differ only in
`current_payment_id`.

## Pruning

`prune_audit_logs(p_dry_run DEFAULT true, p_limit DEFAULT 5000)` returns, for
each table in the policy, how many rows are past retention (`eligible`) and how
many it deleted. One call deletes at most `p_limit` rows, oldest first within
each table, so no single statement removes millions of rows. The financial
tables are excluded twice: the function refuses a policy that names one, and
its `DELETE` filters them out regardless. `supabase/tests/audit_log_retention.sql`
checks that decade-old rows of each survive an unbounded run.
`idx_audit_logs_table_created` serves the per-table cutoff scans.

**Schedule.** `.github/workflows/audit-log-retention.yml` POSTs
`/api/v1/cron/audit-logs` daily at 02:30 UTC with `CRON_SECRET`, and calls again
while the answer has `more: true` (at most 20 calls a run). The project's other
background jobs use the same scheduler; there's no `pg_cron`.

**Dry run first.** The route deletes only when the server has
`AUDIT_LOG_PRUNE=delete`. Without it, every run is a dry run that logs and
returns the counts. To turn deletion on:

1. Let the workflow run for a few days and read the per-table `eligible`
   counts in its log. Check that they're plausible: no financial table should
   appear, and registrations should only be abandoned checkouts.
2. Set the target's `AUDIT_LOG_PRUNE` to `"delete"` in `cloudflare.config.ts` and
   merge; the deploy applies it.
3. Check the next run's log. `deleted` should match the previous day's
   `eligible`, and later runs should delete only what aged past retention since.

To run it by hand, use `SELECT * FROM prune_audit_logs();` (dry run) in the SQL
editor. Pass `false` and a limit to delete.

## Storage

Every run also returns `audit_logs_storage()`: the table's total size including
indexes and TOAST, and its estimated row count. Above 250 MB
(`AUDIT_LOGS_WARN_BYTES` in `src/services/audit/retention.ts`, half of the
Supabase free tier's 500 MB database) the route logs an error, which
[Sentry](./error-monitoring.md) reports. On a paid plan that's an early warning,
not a limit. Raise the constant once the plan's actual limit is confirmed.

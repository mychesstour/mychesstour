# Audit logs: retention and pruning

`audit_logs` holds a snapshot of every insert, update and delete on the audited
tables (`audit_trigger_func`, one `audit_trail` trigger per table), with the
actor and request context. This page covers what's redacted on the way in,
how long rows are kept and how they're removed (#507). What happens to a deleted
account's history is described in [account-deletion.md](./account-deletion.md).

## Redaction

`redact_audit_snapshot()` (`0080_audit_logs_functions.sql`) masks sensitive
columns before the snapshot is written: enough to answer "did this change?",
never enough to rebuild the value (#516, #518, #503).

| Table                                                                | Columns                             | Kept                                               |
| -------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------- |
| `organization_bank_accounts`                                         | `account_number`                    | Last 4 characters (`redact_jsonb_columns`)         |
| `organization_invitations`, `helper_invitations`, `account_handover` | `token_hash`                        | Last 4 characters (#470)                           |
| `player_details`                                                     | `id_hash`                           | Last 4 characters (#1037)                          |
| `oku_verifications`                                                  | `document_path`                     | Nothing: left out of the snapshot (#1093)          |
| `organization_documents`                                             | `storage_path`, `original_filename` | The file extension only (`redact_jsonb_filenames`) |

Filenames keep only an accepted extension (png, jpg, jpeg, webp, pdf), because
the last 4 characters of a name with no extension can be the end of an IC
number. **A new sensitive column must be added to `redact_audit_snapshot()` in
the same PR that adds it.** Tests: `supabase/tests/audit_redaction.sql`.

`date_of_birth`, `gender`, `nationality`, `fide_id` and an OKU verification's
`status` are kept on purpose: an eligibility dispute ("I was entered in the wrong age band") turns on
them. They go when the account is deleted instead
(`purge_account_audit_logs`, [account-deletion.md](./account-deletion.md)).

Who made a change comes from `withAuditContext` / `runWithAuditContext`
(`src/services/supabase/audit-context.ts`, #470): the server sends
`x-audit-actor` and `x-audit-context` on every service-role request inside one,
and the trigger trusts them only on a service-role request. SQL run by hand can
set `app.audit_actor` / `app.audit_context`. Tests:
`supabase/tests/audit_attribution.sql`.

## Retention

**Every row is kept 1 year, money included**, then `prune_audit_logs`
(`supabase/migrations/0080_audit_logs_functions.sql`) deletes it. The money
records themselves stay at least 7 years in their own tables (`payments`,
`refunds`, `payouts`, `ledger`, …), so after a year only the history of how a
record changed, and who changed it, is gone.

The Privacy Policy (the current version's
`src/components/legal/versions/privacy/<version>/PrivacyEn.tsx` and
`PrivacyMs.tsx`, shown on `/privacy` and in the signup modal) publishes the
period. A change touches all of them, plus a new migration.

`audit_trigger_func` finds the row's organization itself (#1093): an
`organizations` row is its own, a row with `organization_id` uses it, and
otherwise the organization of its `tournament_id` or `registration_id`. A row
about a person carries none.

## When an account is deleted

The purge, 30 days after `deleted_at`, ends with
`purge_account_audit_logs(<users.id>)` (#1112), in the same transaction:

- **Deleted at once:** the person's rows that aren't about money, whatever their
  age: the account, player, OKU, guardianship, handover, profile claim, staff
  and role rows, invitations they sent as a player or that reached their
  mailbox, and registrations that were never confirmed.
- **Kept until they are 1 year old, anonymised:** their money rows. These hold ids, amounts,
  states and times, which stay. Personal data in them is replaced with
  `[anonymised]`: today that is the CHIP payment link
  (`checkout_attempts.checkout_url`).
- **Changes they made to someone else's records** (an organization they edited)
  stay with that record, without their id.

Tests: `supabase/tests/audit_account_purge.sql` and
`guardianship_account_deletion.sql`.

## Volume

Measured on a scratch database (2026-11-23), one paid single-player checkout
writes **4 rows, about 3.8 KB of heap** (before indexes): the registration and
payment inserts, then the payment and registration updates at settlement. An
abandoned checkout writes 3 (two inserts and the expiry update).

Pointing a new registration at its first payment attempt
(`registrations.current_payment_id`) used to write a fifth row, about 0.9 KB,
that repeated what the payment's insert already records. `audit_trigger_func`
now skips a `registrations` update whose snapshots differ only in
`current_payment_id`.

## Pruning

`prune_audit_logs(p_dry_run DEFAULT true, p_limit DEFAULT 5000)` returns, for
each table with rows over 1 year old, how many there are (`eligible`) and how
many it deleted. One call deletes at most `p_limit` rows, oldest first, so no
single statement removes millions of rows. It scans the table: the daily job
can afford that, and an index would slow down every audited write.
`supabase/tests/audit_log_retention.sql` checks that every audited table loses
a 13-month-old row and keeps an 11-month-old one.

**Schedule.** `.github/workflows/audit-log-retention.yml` POSTs
`/api/v1/cron/audit-logs` daily at 02:30 UTC with `CRON_SECRET`, and calls again
while the answer has `more: true` (at most 20 calls a run). The project's other
background jobs use the same scheduler; there's no `pg_cron`.

**Dry run first.** The route deletes only when the server has
`AUDIT_LOG_PRUNE=delete`. Without it, every run is a dry run that logs and
returns the counts. To turn deletion on:

1. Let the workflow run for a few days and read the per-table `eligible`
   counts in its log. Check that they're plausible: nothing should count until
   the first rows are 1 year old.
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

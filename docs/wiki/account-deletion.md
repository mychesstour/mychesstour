# Account deletion

There is no self-serve deletion yet. Support starts one by setting `users.deleted_at`, and a job that runs every two weeks deletes the account once 30 days have passed (#1050).

An account is a `users` row, keyed by the Supabase Auth id: `users.id` *is* `auth.users.id`, and deleting the auth user deletes the `users` row by cascade. The person who plays is a `players` row with its own id; `players.user_id` links it to the account, and deleting the account deletes the player row too (#1000). A dependent with no login is a player row with no account: see [Deleting a dependent](#6-deleting-a-dependent).

`/privacy` says that personal profile data is kept for **30 days after the request** and then deleted by the next run, so start the deletion on the day the request arrives. The job runs on the 1st and the 15th of each month, so an account goes 30 to 47 days after the request.

From the moment `deleted_at` is set, the public can't see the player: their profile page is gone, they are left out of starting lists, and a prize they won shows "Deleted player", as it will after the purge. Organizers still see them in their tournament's participants and winners until the purge, and platform admins see everything. Signing in before the purge brings the account back. An application for an organization that was withdrawn when the deletion started stays withdrawn.

Starting a deletion signs the user out everywhere (#1051). A page that is already open can keep working for up to an hour, until its access token runs out; it can't get a new one. After that the only way back is to sign in, which cancels the deletion. An email tells them so: see [The emails](#the-emails). Refreshing a session doesn't count as signing in. A helper's access that ended doesn't come back: the player invites them again.

Our copy of their FIDE and national rating records stays (decided 2026-12-27). It's the federation's public record, and nothing in it points to the account once the player is gone. See [Deleting a rating record](#deleting-a-rating-record).

## What goes and what stays

| Data | What happens | Why |
| -- | -- | -- |
| Auth account (`auth.users`), sign-in identities, `users` row, `players` row | Deleted, the last three by the foreign key cascade from `auth.users`. For someone who has paid, see [Accounts that have paid](#accounts-that-have-paid) | Personal profile data; the auth account holds the email and the name given at signup |
| Avatar, OKU card (storage) | Deleted | Personal files |
| `sensitive_data_consents` (health consent history) | Deleted, by the foreign key cascade | It records consent to hold data that is now gone |
| Their audit history outside money: `users`, `players`, `player_details`, `oku_verifications`, `user_global_roles`, `organization_staff`, and registrations never confirmed | Deleted at once (`purge_account_audit_logs`) | Change history that isn't about money doesn't outlive the account ([audit-logs.md](./audit-logs.md)) |
| Audit rows the user wrote about someone else's record (`changed_by`) | Kept, `changed_by` cleared | They record changes to other records, not to the user |
| `registrations`, `payments`, `refunds`, `payouts` | Kept, `player_id` / `user_id` set to NULL by the foreign key | Financial records, kept at least 7 years (Income Tax Act). This overrides the deletion request |
| The audit rows of those, and of the other money tables | Kept until they are 1 year old, like all audit history, personal data replaced with `[anonymised]` (the CHIP payment link); ids, amounts, states and times survive | They explain a money record for a while after the account is gone |
| Organisation documents the user uploaded | Kept, except those of an application that was never approved: it's withdrawn when the deletion starts, and its documents go 30 days later | Business verification documents belong to the organisation, not the uploader. The daily purge removes them 6 months after the organization is deleted (30 days if it never published a tournament), or 30 days after its application is rejected ([organization-offboarding.md](./organization-offboarding.md)) |
| Bug reports they sent (`bug_reports`) | Kept, `user_id` set to NULL by the foreign key | The report itself was written for publication on GitHub and names no one; only the link to the account is personal |
| `waitlist` entry for their email | Deleted by support in step 3 | Pre-launch email capture (removed from the app in #615; production serves the form again until launch, #822). Production only: the table isn't in the migrations, so skip this line elsewhere |
| `organization_invitations` addressed to their email | Deleted | An invitation holds the invitee's address, whether or not they ever had an account |
| Audit history of invitations addressed to them, at any address the account has had | Deleted at once | An invitation's history holds the invitee's address |
| `guardianships` they are either side of | Deleted by the foreign key cascade. Setting `deleted_at` is refused (`GUARDIAN_HAS_DEPENDENTS`) while they are the guardian on an active guardianship, and revokes every active guardianship over their own player (`end_guardianships_on_deletion`, #1087) | Support settles who looks after any dependent before the account goes |
| `account_handover` they are either side of; `helper_invitations` they sent | Deleted by the foreign key cascade | A handover or invitation means nothing once either side is gone |
| `helper_invitations` that reached their mailbox from someone else | Deleted by `purge_account` | The row holds their address but no key to their account |
| Audit history of those guardianships, handovers and helper invitations | Deleted at once, for either side | It says who acted for whom, and why |
| Audit history of `profile_claim_requests` they made, or about their player | Deleted at once | Not about money |

## Accounts that have paid

Payment records are kept for at least 7 years, and `checkout_attempts.payer_user_id` refuses to let go of the account that paid. So an account with a paid attempt is **closed** instead of deleted (a free entry isn't a payment):

- Everything in the table above still goes, the player included.
- The `users` row stays as an empty shell with `closed_at` set. Its email becomes `closed-<id>@account.invalid`, so the person can sign up again with the same address, as a new account.
- Supabase Auth soft-deletes the login, which wipes the address, the password and the sessions but keeps the row. Nobody can sign in to it, and it can't be brought back.
- Once its paid attempts no longer name it, the job deletes the shell. Nothing clears them yet: that comes with deleting payment records after 7 years, and an accountant still has to confirm how those years are counted ([business-rules.md](./business-rules.md#open-questions)).

## The job

`account-purge.yml` calls `POST /api/v1/cron/accounts` on the 1st and the 15th of each month at 04:00 UTC (`src/services/accounts/purge.ts`). For each account from `accounts_due_for_purge()`:

1. It deletes the player's folders, `players/<player id>/` in `avatars` and `oku-documents`. If that fails, the account stays for the next run.
2. `purge_account()` does the rest in one transaction. It checks again that the owner hasn't come back and that nothing is unsettled, then deletes or closes the account, and deletes its audit history last, because the delete writes audit rows too.
3. For a closed account, it deletes the login through Supabase Auth. If that fails, the account is listed again in the next run.

An account with something unsettled is skipped, reported to Sentry through `console.error` and tried again in the next run. The run logs how many were deleted, closed, held back and failed.

## The emails

The account holder is emailed at each step, in their language and whatever their notification settings are. Nobody else is: not a guardian, not a helper (#1052).

| Email | When | Sent by |
| -- | -- | -- |
| Deletion started | `deleted_at` is first set | `account-emails.yml`, hourly |
| Deletion cancelled | A sign-in clears `deleted_at` | The sign-in itself, or the hourly job if it didn't get to it |
| Account deleted | The purge has deleted or closed the account | The purge, to the address it read before the delete |

The first two start in the database, which can't send email. Its triggers leave a row in `account_deletion_emails`, and `claim_account_deletion_emails()` hands each row out once (`src/services/accounts/notify.ts`). There is one row per user, holding the latest step, so someone who signs in before the first email went out only hears that the deletion was cancelled. Clearing `deleted_at` by hand sends nothing.

The first email gives the day the 30 days end, as a Malaysia date. The account goes in the next run after that, up to 17 days later.

A failed email is reported to Sentry and not sent again. After the purge there is no address left to try.

## 1. Check the request

1. Confirm the request came from the account's own email address. If it didn't, reply to that address and wait for confirmation.
2. Look up the account and note its `users.id` (also the auth id) and the player id:

   ```sql
   SELECT u.id AS user_id, p.id AS player_id, u.email, p.first_name, p.last_name, u.deleted_at
   FROM users u LEFT JOIN players p ON p.user_id = u.id
   WHERE lower(u.email) = lower('<their email>');
   ```

## 2. Start the deletion

```sql
UPDATE users SET deleted_at = now() WHERE id = '<users.id>';
```

The database refuses while something is unsettled, and names it. Settle it, then run the update again:

| Refusal | What to do |
| -- | -- |
| `GUARDIAN_HAS_DEPENDENTS` | They act for a dependent. They revoke the guardianship or hand the account over first, which also settles a pending handover |
| `ACCOUNT_OWNS_ORGANIZATION` | They own an organization. They transfer it (#959) or delete it (#676) first. Other staff can leave freely |
| `ACCOUNT_HAS_GLOBAL_ROLE` | Remove their platform role deliberately |
| `ACCOUNT_HAS_PENDING_PAYMENT` | Wait for the payment to settle or expire (10 minutes) |
| `ACCOUNT_HAS_PENDING_REFUND` | Let the refund finish |
| `ACCOUNT_HAS_UPCOMING_ENTRY` | They are entered in a tournament that hasn't ended. Entries can't be withdrawn for a refund, so wait until it's over |

`SELECT account_deletion_blocker('<users.id>');` gives the same answer without changing anything. It shows only the first thing in the way.

## 3. Finish the request

1. Production only: `DELETE FROM waitlist WHERE lower(email) = lower('<their email>');`. The table isn't in the migrations, so the job doesn't know it.
2. Reply that the deletion has started. The app emails them the date, how to cancel, and what is kept (see [The emails](#the-emails)). GitHub can run the hourly job late, so check that it went out: `SELECT * FROM account_deletion_emails WHERE user_id = '<users.id>';` returns no row once it did.
3. Record only the ticket and the date. Don't copy their personal details into the ticket or anywhere else.

## 4. If the job holds an account back

Sentry shows `Account <id>: due for deletion but held back by …` or `… the next run tries again`. For the first, settle what it names, as in step 2. For the second, look at the error in the message. After fixing it, run the **Account purge** workflow by hand from the Actions tab. The next scheduled run can be two weeks away.

To check that an account is gone:

```sql
-- 0, or for a closed account one row with closed_at set and no real address.
SELECT id, email, closed_at FROM users WHERE id = '<users.id>';
-- Both should return 0.
SELECT count(*) FROM players WHERE id = '<player id>';
SELECT count(*) FROM audit_logs
WHERE table_name IN ('users', 'user_global_roles', 'organization_staff', 'players',
                     'player_details', 'oku_verifications')
  AND record_id IN ('<users.id>', '<player id>');
```

## Deleting a dependent

A guardian can ask for a dependent they look after to be deleted. The dependent has no account, so there is no auth user and no `users` row: the player row is the whole record. The job doesn't do this, so support does it by hand.

Removing a dependent in the app doesn't delete them. Their profile is kept with no time limit, so they can claim it later (#1038); an automatic purge was decided against on 2026-12-31 (#1039). The last guardian can still ask for it to be deleted, and so can the player once they're 18.

1. Confirm the request came from the guardian's own address, and that the guardianship is active, or was the last one if the dependent was already removed. For an adult who asks themselves, check their name and identity document as for a claim. If the dependent has a pending row in `profile_claim_requests`, review it at `/admin/profile-claims` first: they are asking for this record themselves (#1038).
2. Check that nothing is unsettled. Every count should be 0:

   ```sql
   SELECT
     (SELECT count(*) FROM registrations
       WHERE player_id = '<player id>' AND status = 'pending_payment')  AS pending_payments,
     (SELECT count(*) FROM refunds f JOIN registrations r ON r.id = f.registration_id
       JOIN checkout_refunds c ON c.id = f.checkout_refund_id
       WHERE r.player_id = '<player id>' AND c.processed_at IS NULL)    AS pending_refunds,
     (SELECT count(*) FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
       WHERE r.player_id = '<player id>' AND r.status = 'confirmed'
         AND t.end_date >= current_date)                                AS upcoming_entries;
   ```

   Then revoke the guardianship (`revoke_dependent`), if it's still active.
3. Supabase dashboard → **Storage**: delete the folder `players/<player id>/` in `avatars` and `oku-documents`. Don't use SQL: Supabase blocks direct deletes from `storage.objects`.
4. In one transaction: `DELETE FROM players WHERE id = '<player id>'`, which takes the dependent's guardianships, invitations and claims with it, then `SELECT * FROM purge_account_audit_logs('<player id>')`. The function takes a deleted player id as well as a deleted account id: the two never collide.
5. Check with the `players` and `audit_logs` queries from step 4 above, then reply to whoever asked.

## Outside this database

These hold some of the same data under their own retention and are not touched by this runbook:

- **CHIP** keeps payment records under its own obligations as the payment processor.
- **Cloudflare Email Service** keeps delivery logs for emails we sent the user. **Resend** keeps its logs of emails sent before #243 until the Resend account is deleted (#934).

## Deleting a rating record

Only when someone emails privacy@mychesstour.com and asks for this record to be deleted. Deleting an account doesn't do it, and the person may never have had an account: we hold MCF's whole list.

1. Delete their account first, if they asked for that too. If they keep it, clear `fide_id` on their `players` row, with `fide_rating_verified` set to false, or delete their `player_national_rating_ids` row for the country. A FIDE record can't be deleted while a player holds its ID.
2. Delete the record. Its ratings go with it.

   ```sql
   DELETE FROM national_players WHERE id = <MCF ID> AND country = 'MY';
   DELETE FROM fide_players WHERE id = <FIDE ID>;
   ```

3. Tell them that MCF's list is imported every month, so the MCF record comes back until MCF takes them off its list. The FIDE record only comes back if a player adds that FIDE ID again.

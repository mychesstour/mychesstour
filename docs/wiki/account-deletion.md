# Account deletion runbook

How support deletes a player's account when they ask. There is no self-serve deletion yet, so this is a manual process run by a platform admin with Supabase dashboard access.

An account is a `users` row, keyed by the Supabase Auth id: `users.id` *is* `auth.users.id`, and deleting the auth user deletes the `users` row by cascade. The person who plays is a `players` row with its own id; `players.user_id` links it to the account, and deleting the account deletes the player row too (#1000). A dependent with no login is a player row with no account: see [Deleting a dependent](#6-deleting-a-dependent).

`/privacy` promises that personal profile data is gone **within 30 days of the request**. Start the clock when the request arrives.

From the moment `deleted_at` is set, the public can't see the player: their profile page is gone, and they are left out of starting lists and prize winners, as they will be after the purge. Organizers still see them in their tournament's participants, and platform admins see everything. Signing in within the 30 days brings them back.

## Changes planned in #1050

Decided on 2026-12-26, but not built yet:

- **Every player is deleted completely**, as below, with or without a FIDE ID or a national rating ID. Their entries stay without a name.
- **An organization's owner can't delete their account** until they transfer ownership (#959) or delete the organization (#676).

Our copy of their FIDE and national rating records stays (decided 2026-12-27). It's the federation's public record, and nothing in it points to the account once the player is gone. See [Deleting a rating record](#deleting-a-rating-record).

## What goes and what stays

| Data | What happens | Why |
| -- | -- | -- |
| Auth account (`auth.users`), sign-in identities, `users` row, `players` row | Deleted, the last three by the foreign key cascade from `auth.users` | Personal profile data; the auth account holds the email and the name given at signup |
| Avatar, OKU card (storage) | Deleted | Personal files |
| `sensitive_data_consents` (health consent history) | Deleted, by the foreign key cascade | It records consent to hold data that is now gone |
| Their audit history outside money: `users`, `players`, `player_details`, `oku_verifications`, `user_global_roles`, `organization_staff`, and registrations never confirmed | Deleted at once (`purge_account_audit_logs`) | Change history that isn't about money doesn't outlive the account ([audit-logs.md](./audit-logs.md)) |
| Audit rows the user wrote about someone else's record (`changed_by`) | Kept, `changed_by` cleared | They record changes to other records, not to the user |
| `registrations`, `payments`, `refunds`, `payouts` | Kept, `player_id` / `user_id` set to NULL by the foreign key | Financial records, kept at least 7 years (Income Tax Act). This overrides the deletion request |
| The audit rows of those, and of the other money tables | Kept until they are 1 year old, like all audit history, personal data replaced with `[anonymised]` (the CHIP payment link); ids, amounts, states and times survive | They explain a money record for a while after the account is gone |
| Organisation documents the user uploaded | Kept | Business verification documents belong to the organisation, not the uploader. The daily purge removes them 6 months after the organization is deleted (30 days if it never published a tournament), or 30 days after its application is rejected ([organization-offboarding.md](./organization-offboarding.md)) |
| Bug reports they sent (`bug_reports`) | Kept, `user_id` set to NULL by the foreign key | The report itself was written for publication on GitHub and names no one; only the link to the account is personal |
| `waitlist` entry for their email | Deleted | Pre-launch email capture (removed from the app in #615; production serves the form again until launch, #822). Production only: the table isn't in the migrations, so skip this line elsewhere |
| `organization_invitations` addressed to their email | Deleted | An invitation holds the invitee's address, whether or not they ever had an account |
| Audit history of invitations addressed to them, at any address the account has had | Deleted at once | An invitation's history holds the invitee's address |
| `guardianships` they are either side of | Deleted by the foreign key cascade. Setting `deleted_at` is refused (`GUARDIAN_HAS_DEPENDENTS`) while they are the guardian on an active guardianship, and revokes every active guardianship over their own player (`end_guardianships_on_deletion`, #1087) | Support settles who looks after any dependent before the account goes |
| `account_handover` they are either side of; `helper_invitations` they sent | Deleted by the foreign key cascade | A handover or invitation means nothing once either side is gone |
| `helper_invitations` that reached their mailbox from someone else | Deleted by hand in step 4 | The row holds their address but no key to their account |
| Audit history of those guardianships, handovers and helper invitations | Deleted at once, for either side | It says who acted for whom, and why |
| Audit history of `profile_claim_requests` they made, or about their player | Deleted at once | Not about money |

The foreign keys to `users` and `players` are `ON DELETE SET NULL` or `ON DELETE CASCADE`, so nothing on this list refuses the delete; step 2 is about what support has to settle first. The audit-log step is the part that is easy to forget: deleting the rows does **not** reach `audit_logs`, which still holds full copies of them (#503).

## 1. Check the request

1. Confirm the request came from the account's own email address. If it didn't, reply to that address and wait for confirmation.
2. Look up the account and note its `users.id` (also the auth id) and the player id:

   ```sql
   SELECT u.id AS user_id, p.id AS player_id, u.email, p.first_name, p.last_name, u.deleted_at
   FROM users u LEFT JOIN players p ON p.user_id = u.id
   WHERE lower(u.email) = lower('<their email>');
   ```

## 2. Check nothing is in flight

Run with the `users.id` and player id from step 1. Every count should be 0. If one isn't, deal with it first: deleting the account would leave money or an organisation half-handled.

```sql
SELECT
  -- A payment attempt the player may still complete. Wait for it to expire
  -- (10 minutes) or settle.
  (SELECT count(*) FROM registrations
    WHERE player_id = '<player id>' AND status = 'pending_payment')         AS pending_payments,
  -- A refund not yet settled. Let it finish first.
  (SELECT count(*) FROM refunds f JOIN registrations r ON r.id = f.registration_id
    WHERE r.player_id = '<player id>' AND f.processed_at IS NULL)           AS pending_refunds,
  -- A confirmed entry in a tournament that hasn't ended. Ask the player
  -- whether they are withdrawing; refunds follow the tournament's policy.
  (SELECT count(*) FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
    WHERE r.player_id = '<player id>' AND r.status = 'confirmed'
      AND t.end_date >= current_date)                                        AS upcoming_entries,
  -- Organisations they belong to. If they are the only admin, someone else
  -- has to be made admin first or the organisation is left unmanaged.
  (SELECT count(*) FROM organization_staff WHERE user_id = '<users.id>') AS org_memberships,
  -- Platform roles. Remove deliberately rather than as a side effect.
  (SELECT count(*) FROM user_global_roles WHERE user_id = '<users.id>')        AS global_roles,
  -- Someone they act for, or who acts for them, through an active
  -- guardianship. Settle who looks after the dependent first: a guardian
  -- revokes or hands over the account (account handover), and setting deleted_at
  -- is refused (GUARDIAN_HAS_DEPENDENTS) until they do; a helper is removed by
  -- the player. Ended guardianships are deleted in step 4.
  (SELECT count(*) FROM guardianships
    WHERE (guardian_user_id = '<users.id>' OR dependent_player_id = '<player id>')
      AND status = 'active')                                                 AS active_guardianships;
```

## 3. Delete their files

Supabase dashboard → **Storage**:

- `avatars` → delete the folder `users/<users.id>/`
- `oku-documents` → delete the folder `players/<player id>/`

Use the dashboard or the Storage API, not SQL: Supabase blocks direct deletes from `storage.objects`. Leave `organization-documents` alone: the retention purge removes those on its own schedule (see the table above).

## 4. Delete the account and its audit history

One transaction, in this order, run in the SQL editor. Deleting the `auth.users` row is what deletes the account: it cascades to the sign-in identities and sessions, to `users`, and from there to `players`. Doing it inside the transaction means they can't sign in and write new data halfway through, and a RESTRICT key left over rolls the whole thing back. `purge_account_audit_logs` has to run **after** the delete, because the delete itself writes one more audit row carrying the full pre-delete row.

```sql
BEGIN;

DELETE FROM waitlist WHERE lower(email) = lower('<their email>');  -- production only
DELETE FROM organization_invitations WHERE email = lower('<their email>');

-- Helper invitations other players sent to their mailbox. Their own
-- invitations, handovers and guardianships go by cascade below.
DELETE FROM helper_invitations
WHERE canonical_email(target_email) = canonical_email('<their email>');

-- Cascades to users, then players, sensitive_data_consents,
-- organization_staff and user_global_roles; sets player_id / user_id /
-- winner / *_by to NULL everywhere else.
-- Nothing refuses this delete: an active guardianship over a dependent goes
-- with it, which is why step 2 has to show none.
DELETE FROM auth.users WHERE id = '<users.id>';

-- Expect rows_deleted > 0, and rows_anonymised > 0 if they ever checked out.
-- changed_by_cleared is usually 0 here, because the delete above already
-- nulled changed_by through the foreign key. It finds the player id, and
-- every address the account has had, in the audit rows themselves (#1112).
SELECT * FROM purge_account_audit_logs('<users.id>');

COMMIT;
```

The function refuses (`USER_NOT_DELETED`) if the `users` row still exists without `deleted_at`, so it cannot erase the history of a live account. Running it again is safe and reports zero rows.

## 5. Verify

```sql
-- All of these should return 0.
SELECT count(*) FROM auth.users WHERE id = '<users.id>';
SELECT count(*) FROM users WHERE id = '<users.id>';
SELECT count(*) FROM players WHERE id = '<player id>';
SELECT count(*) FROM audit_logs
WHERE table_name IN ('users', 'user_global_roles', 'organization_staff', 'players',
                     'player_details', 'oku_verifications')
  AND record_id IN ('<users.id>', '<player id>');
SELECT count(*) FROM audit_logs
WHERE table_name IN ('organization_invitations', 'helper_invitations', 'account_handover')
  AND concat(old_data::text, new_data::text) ILIKE '%<their email>%';
SELECT count(*) FROM audit_logs
WHERE table_name IN ('guardianships', 'account_handover', 'helper_invitations', 'profile_claim_requests')
  AND (concat(old_data::text, new_data::text) LIKE '%<users.id>%'
       OR concat(old_data::text, new_data::text) LIKE '%<player id>%');
```

## 6. Deleting a dependent

A guardian can ask for a dependent they look after to be deleted. The dependent has no account, so there is no auth user and no `users` row: the player row is the whole record.

1. Confirm the request came from the guardian's own address, and that the guardianship is active.
2. Run step 2 with the dependent's player id, and with `'<users.id>'` set to a value that matches nothing (`'00000000-0000-0000-0000-000000000000'`). Then revoke the guardianship (`revoke_dependent`) so the active count is 0.
3. Delete the folder `players/<player id>/` in `oku-documents`. A dependent has no avatar.
4. In one transaction: delete the dependent's helper invitations, claims and guardianships as in step 4 (by `dependent_player_id`), then `DELETE FROM players WHERE id = '<player id>'`, then `SELECT * FROM purge_account_audit_logs('<player id>')`. The function takes a deleted player id as well as a deleted account id: the two never collide.
5. Verify with the `players` and guardianship queries from step 5.

## 7. Close the request

Reply to the requester that their account has been deleted, and note that payment records are kept for at least 7 years as the law requires. Record only the ticket and the completion date. Don't copy their personal details into the ticket or anywhere else.

## Outside this database

These hold some of the same data under their own retention and are not touched by this runbook:

- **CHIP** keeps payment records under its own obligations as the payment processor.
- **Cloudflare Email Service** keeps delivery logs for emails we sent the user. **Resend** keeps its logs of emails sent before #243 until the Resend account is deleted (#934).

## Deleting a rating record

Only when someone emails privacy@mychesstour.com and asks for this record to be deleted. Deleting an account doesn't do it, and the person may never have had an account: we hold MCF's whole list.

1. Delete their account first, if they asked for that too. If they keep it, clear the ID on their `players` row (`fide_id` with `fide_rating_verified` set to false, or `national_rating_id` and `national_rating_country` with `national_rating_verified` set to false). A FIDE record can't be deleted while a player holds its ID.
2. Delete the record. Its ratings go with it.

   ```sql
   DELETE FROM national_players WHERE id = <MCF ID> AND country = 'MY';
   DELETE FROM fide_players WHERE id = <FIDE ID>;
   ```

3. Tell them that MCF's list is imported every month, so the MCF record comes back until MCF takes them off its list. The FIDE record only comes back if a player adds that FIDE ID again.

# Account deletion runbook

How support deletes a player's account when they ask. There is no self-serve deletion yet, so this is a manual process run by a platform admin with Supabase dashboard access.

An account is a `users` row, keyed by the Supabase Auth id: `users.id` *is* `auth.users.id`, and deleting the auth user deletes the `users` row by cascade. The person who plays is a `player_profiles` row with its own id; `player_profiles.user_id` links it to the account, and deleting the account deletes the player row too (#1000). A dependent with no login is a player row with no account: see [Deleting a dependent](#6-deleting-a-dependent).

`/privacy` promises that personal profile data is gone **within 30 days of the request**. Start the clock when the request arrives.

## What goes and what stays

| Data | What happens | Why |
| -- | -- | -- |
| Auth account (`auth.users`), sign-in identities, `users` row, `player_profiles` row | Deleted, the last three by the foreign key cascade from `auth.users` | Personal profile data; the auth account holds the email and the name given at signup |
| Avatar, OKU card (storage) | Deleted | Personal files |
| `sensitive_data_consents` (health and financial consent history) | Deleted, by the foreign key cascade | It records consent to hold data that is now gone |
| `users` / `player_profiles` audit history | Kept as rows, every personal field replaced with `[anonymised]` | The history of *when* the account changed survives; the content does not |
| Other audit rows the user wrote (`changed_by`) | Kept, `changed_by` cleared | They record changes to other records, not to the user |
| `registrations`, `prize_awards`, `payments`, `refunds`, `payouts` and their audit rows | Kept, `player_id` / `user_id` set to NULL by the foreign key | Financial records, kept 7 years (Income Tax Act). This overrides the deletion request |
| Organisation documents the user uploaded | Kept | Business verification documents belong to the organisation, not the uploader. The daily purge removes them 1 year after the organiser partnership ends or the application was turned down ([organization-offboarding.md](./organization-offboarding.md)) |
| Bug reports they sent (`bug_reports`) | Kept, `user_id` set to NULL by the foreign key | The report itself was written for publication on GitHub and names no one; only the link to the account is personal |
| `waitlist` entry for their email | Deleted | Pre-launch email capture (removed from the app in #615; production serves the form again until launch, #822). Production only: the table isn't in the migrations, so skip this line elsewhere |
| `organization_invitations` addressed to their email | Deleted | An invitation holds the invitee's address, whether or not they ever had an account |
| Audit history of invitations addressed to them, at any address the account has had | Kept as rows, the address (and everything but ids, status and timestamps) replaced with `[anonymised]` | Invitations are audited (#470); the organization's record of who was invited when survives, by id |
| `guardianships`, `account_claims` they are either side of; `helper_invitations` they sent or that reached their mailbox | Deleted by hand in step 4, once support has settled who looks after any dependent | The foreign keys refuse the account's delete while these exist (below) |
| Audit history of those guardianship rows | Kept as rows, ids, states and timestamps only; the address, token hash and relationship replaced with `[anonymised]` (#965). A guardianship also keeps its Terms version and acceptance time | Who acted for whom, and when, survives by id; what the link said about the person does not |

Most foreign keys to `users` and `player_profiles` are `ON DELETE SET NULL` or `ON DELETE CASCADE`. Six are `ON DELETE RESTRICT`, so the delete fails with a foreign key violation while any of these rows exist:

| Foreign key | Why it refuses |
| -- | -- |
| `guardianships.guardian_user_id`, `guardianships.dependent_player_id` | A dependent's entries and payments can't lose the person who acted for them by cascade (#706) |
| `account_claims.guardian_user_id`, `account_claims.dependent_player_id` | A handover in progress belongs to both sides |
| `helper_invitations.player_user_id` | The invitation is the player's request for a helper |
| `sensitive_data_consents.granted_by` | A guardian's or helper's grant on someone else's behalf is the evidence that consent was given; it goes with the dependent's player row, not the grantor's account |

Step 2 counts them, and step 4 deletes what can go. The audit-log step is the part that is easy to forget: deleting the rows does **not** reach `audit_logs`, which still holds full copies of them (#503).

## 1. Check the request

1. Confirm the request came from the account's own email address. If it didn't, reply to that address and wait for confirmation.
2. Look up the account and note its `users.id` (also the auth id) and the player id:

   ```sql
   SELECT u.id AS user_id, p.id AS player_id, u.email, p.first_name, p.last_name, u.deleted_at
   FROM users u LEFT JOIN player_profiles p ON p.user_id = u.id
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
  -- A prize from a platform-distributed pool not yet paid (#523). Deleting the
  -- account leaves the award with no winner, and it can't be sent.
  (SELECT count(*) FROM prize_awards
    WHERE player_id = '<player id>' AND approval <> 'rejected'
      AND processed_at IS NULL)                                              AS unpaid_prizes,
  -- Organisations they belong to. If they are the only admin, someone else
  -- has to be made admin first or the organisation is left unmanaged.
  (SELECT count(*) FROM organization_memberships WHERE user_id = '<users.id>') AS org_memberships,
  -- Platform roles. Remove deliberately rather than as a side effect.
  (SELECT count(*) FROM user_global_roles WHERE user_id = '<users.id>')        AS global_roles,
  -- Someone they act for, or who acts for them, through an active
  -- guardianship. Settle who looks after the dependent first: a guardian
  -- revokes or hands over the account (account claim); a helper is removed by
  -- the player. Ended guardianships are deleted in step 4.
  (SELECT count(*) FROM guardianships
    WHERE (guardian_user_id = '<users.id>' OR dependent_player_id = '<player id>')
      AND status = 'active')                                                 AS active_guardianships,
  -- A pending account handover. Let it expire or cancel it first.
  (SELECT count(*) FROM account_claims
    WHERE (guardian_user_id = '<users.id>' OR dependent_player_id = '<player id>')
      AND status = 'pending')                                                AS pending_claims,
  -- Consent they gave on another player's behalf. That record has to stay
  -- with the other player: delete theirs only once the dependent's player
  -- row is gone or the consent is withdrawn and re-granted by someone else.
  (SELECT count(*) FROM sensitive_data_consents
    WHERE granted_by = '<users.id>' AND player_id <> '<player id>')          AS consents_for_others;
```

## 3. Delete their files

Supabase dashboard → **Storage**:

- `avatars` → delete the folder `users/<users.id>/`
- `oku-documents` → delete the folder `players/<player id>/`

Use the dashboard or the Storage API, not SQL: Supabase blocks direct deletes from `storage.objects`. Leave `organization-documents` alone: the retention purge removes those on its own schedule (see the table above).

## 4. Delete the account and anonymise the audit history

One transaction, in this order, run in the SQL editor. Deleting the `auth.users` row is what deletes the account: it cascades to the sign-in identities and sessions, to `users`, and from there to `player_profiles`. Doing it inside the transaction means they can't sign in and write new data halfway through, and a RESTRICT key left over rolls the whole thing back. `anonymise_user_audit_logs` has to run **after** the delete, because the delete itself writes one more audit row carrying the full pre-delete row.

```sql
BEGIN;

DELETE FROM waitlist WHERE lower(email) = lower('<their email>');  -- production only
DELETE FROM organization_invitations WHERE email = lower('<their email>');

-- The guardianship rows the RESTRICT keys protect, now that step 2 found none
-- active or pending: invitations they sent, invitations to their mailbox,
-- invitations tied to their ended guardianships, then the claims and the
-- ended guardianships themselves (age-out notices go by cascade).
DELETE FROM helper_invitations
WHERE player_user_id = '<users.id>'
   OR canonical_email(email) = canonical_email('<their email>')
   OR guardianship_id IN (SELECT id FROM guardianships
                          WHERE guardian_user_id = '<users.id>'
                             OR dependent_player_id = '<player id>');
DELETE FROM account_claims
WHERE guardian_user_id = '<users.id>' OR dependent_player_id = '<player id>';
DELETE FROM guardianships
WHERE (guardian_user_id = '<users.id>' OR dependent_player_id = '<player id>')
  AND status <> 'active';

-- Cascades to users, then player_profiles, player_bank_accounts,
-- sensitive_data_consents, tournament_winners, organization_memberships and
-- user_global_roles; sets player_id / user_id / *_by to NULL everywhere else.
-- Still refused (foreign key violation) if step 2 wasn't clean: see the
-- RESTRICT table above.
DELETE FROM auth.users WHERE id = '<users.id>';

-- Expect snapshots_anonymised > 0. changed_by_cleared is usually 0 here,
-- because the delete above already nulled changed_by through the foreign key.
-- Also anonymises the account's player row history, finding the player id
-- through the audit rows, the audit rows of invitations addressed to them,
-- finding every address they've had in their own users audit history, and of
-- the guardianships, account claims and helper invitations they were part of.
SELECT * FROM anonymise_user_audit_logs('<users.id>');

COMMIT;
```

The function refuses (`USER_NOT_DELETED`) if the `users` row still exists without `deleted_at`, so it cannot strip the history of a live account. Running it again is safe and reports zero rows.

## 5. Verify

```sql
-- All of these should return 0.
SELECT count(*) FROM auth.users WHERE id = '<users.id>';
SELECT count(*) FROM users WHERE id = '<users.id>';
SELECT count(*) FROM player_profiles WHERE id = '<player id>';
SELECT count(*) FROM audit_logs
WHERE table_name IN ('users', 'player_profiles')
  AND record_id IN ('<users.id>', '<player id>')
  AND concat(old_data::text, new_data::text) ILIKE '%<their email>%';
SELECT count(*) FROM audit_logs
WHERE table_name = 'player_profiles'
  AND record_id = '<player id>'
  AND concat(old_data::text, new_data::text) ILIKE '%<their last name>%';
SELECT count(*) FROM audit_logs
WHERE table_name IN ('organization_invitations', 'helper_invitations', 'account_claims')
  AND concat(old_data::text, new_data::text) ILIKE '%<their email>%';
SELECT count(*) FROM audit_logs
WHERE table_name IN ('guardianships', 'account_claims', 'helper_invitations')
  AND ('<users.id>' IN (COALESCE(new_data, old_data) ->> 'guardian_user_id',
                        COALESCE(new_data, old_data) ->> 'player_user_id')
       OR COALESCE(new_data, old_data) ->> 'dependent_player_id' = '<player id>')
  AND concat(old_data::text, new_data::text) ~ '"relationship": "[a-z_]+"';
```

## 6. Deleting a dependent

A guardian can ask for a dependent they look after to be deleted. The dependent has no account, so there is no auth user and no `users` row: the player row is the whole record.

1. Confirm the request came from the guardian's own address, and that the guardianship is active.
2. Run step 2 with the dependent's player id, and with `'<users.id>'` set to a value that matches nothing (`'00000000-0000-0000-0000-000000000000'`). Then revoke the guardianship (`revoke_dependent`) so the active count is 0.
3. Delete the folder `players/<player id>/` in `oku-documents`. A dependent has no avatar.
4. In one transaction: delete the dependent's helper invitations, claims and guardianships as in step 4 (by `dependent_player_id`), then `DELETE FROM player_profiles WHERE id = '<player id>'`, then `SELECT * FROM anonymise_user_audit_logs('<player id>')`. The function takes a deleted player id as well as a deleted account id: the two never collide.
5. Verify with the `player_profiles` and guardianship queries from step 5.

## 7. Close the request

Reply to the requester that their account has been deleted, and note that payment records are kept for 7 years as the law requires. Record only the ticket and the completion date. Don't copy their personal details into the ticket or anywhere else.

## Outside this database

These hold some of the same data under their own retention and are not touched by this runbook:

- **CHIP** keeps payment records under its own obligations as the payment processor.
- **Cloudflare Email Service** keeps delivery logs for emails we sent the user. **Resend** keeps its logs of emails sent before #243 until the Resend account is deleted (#934).

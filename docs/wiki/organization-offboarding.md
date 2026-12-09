# Organization offboarding and verification-document retention

What happens to an organization's business verification documents (SSM or ROS registration and supporting evidence) when its partnership with MY Chess Tour ends (#669). The Privacy Policy keeps them for **up to 1 year after the organiser partnership ends, or after an organiser application is turned down**, and longer only while a payout, claw-back, dispute or legal obligation still needs them.

The documents are rows in `organization_documents` pointing at files in the private `organization-documents` bucket (`users/{user_id}/org-kyb/…`). Their audit history redacts the storage path and file name.

## When the clock starts

`organizations.partnership_ended_at` holds the moment the 1-year clock starts. NULL means the partnership is ongoing, or the application is still under review.

| Event                                           | `partnership_ended_at`                           | Set by                                  |
| ----------------------------------------------- | ------------------------------------------------ | --------------------------------------- |
| An admin rejects the application                | The rejection time (`reviewed_at`)               | Trigger `track_partnership_end`         |
| The applicant resubmits a rejected application  | Cleared: the documents are under review again    | Trigger                                 |
| The organization is soft-deleted (`deleted_at`) | The deletion time, unless the clock already runs | Trigger                                 |
| An approved organization's partnership ends     | The time you give                                | `end_organization_partnership(org, at)` |

There is no termination feature in the app yet. Until there is, operations records the end of an approved organization's partnership by hand, whether MY Chess Tour ended it, the organizer asked to leave, or it ended on breach under Organizer Agreement clause 11. A termination feature should call the same function.

```sql
-- Defaults to now(). Refused if the partnership already ended
-- (ORG_PARTNERSHIP_ALREADY_ENDED), if the organization isn't approved
-- (ORG_PARTNERSHIP_NOT_ACTIVE: <status>), or for a time in the future.
SELECT end_organization_partnership('<organizations.id>');
```

Recording the end only starts the retention clock. It doesn't stop the organization publishing or take its members away; do that separately.

## Keeping documents longer: holds

An outstanding claw-back (Organizer Agreement clause 8), a dispute or a legal hold can need the evidence after the year is up. Put the organization on hold, and lift the hold once the matter is closed:

```sql
INSERT INTO organization_document_holds (organization_id, reason, held_by)
VALUES ('<organizations.id>', 'Claw-back of the KL Open advance, case #123', '<your users.id>');

DELETE FROM organization_document_holds WHERE organization_id = '<organizations.id>';
```

The table is service-role only (no client can read it), because it says why an organization is under scrutiny. The purge also skips, without a hold, any organization that has a payout still in flight (not settled and not rejected) as organizer or as beneficiary.

## The purge

`organization-document-retention.yml` calls `POST /api/v1/cron/organization-documents` daily at 03:30 UTC (11:30 MYT). Each call:

1. reads `organization_documents_due_for_purge(20)`: every document of up to 20 organizations whose partnership ended **51 or more weeks** ago, with documents left, no hold and no payout in flight, the longest-ended first. The week short of a year leaves room for a missed run while staying inside the year the policy allows;
2. for each organization, removes the files through the Storage API (Supabase blocks deleting `storage.objects` from SQL), then deletes the rows. If storage fails, the rows stay and the next run retries, so no file is orphaned;
3. logs each organization's id and how many documents went, never the paths.

The route answers `more: true` while a full batch made progress, and the workflow keeps calling up to 10 times a run.

A rejected organization whose documents were purged can still resubmit. Its application then has no documents and the applicant uploads new ones.

## Hard-deleting an organization

Organizations are soft-deleted (`deleted_at`). `organization_documents.organization_id` is `ON DELETE RESTRICT`, so a hard delete is refused while documents remain: a cascade would drop the rows and leave the files with nothing pointing at them. Let the purge run first, or remove the files and rows by hand in that order.

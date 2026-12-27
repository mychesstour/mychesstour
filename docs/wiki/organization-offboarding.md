# Organization offboarding and verification-document retention

What happens to an organization's business verification documents (SSM, ROS or Sports Commissioner registration and supporting evidence) when it leaves MY Chess Tour (#669, revised in #1098).

The documents are rows in `organization_documents` pointing at files in the private `organization-documents` bucket (`users/{user_id}/org-kyb/…`). A document has no type: the reviewer reads the file. Its audit history redacts the storage path and file name.

## When the clock starts

| Event | Documents purged | Clock |
| --- | --- | --- |
| The organization is soft-deleted, having published a tournament | **6 months** later | `organizations.deleted_at` |
| The organization is soft-deleted, never having published one | **30 days** later | `organizations.deleted_at` |
| Its application is rejected, and not sent again | **30 days** later | `organization_applications.reviewed_at` of the latest submission |

If both apply, the earlier date counts. There is no separate "partnership ended" stamp any more (`partnership_ended_at` and `end_organization_partnership` were dropped in #1092 and #1098), and no hold table (`organization_document_holds` is gone).

For those 30 days a rejected applicant can amend and resubmit (#582) without uploading everything again. Resubmitting puts the application back under review, which stops the clock. After the purge they can still resubmit, but need to upload at least one document again. The rejection email and the amend page give the date in UTC, the server's time (`REJECTED_DOCUMENT_DAYS` in `src/lib/organizations/document-retention.ts`, which a test keeps equal to the SQL).

The purge skips an organization while a payout to it or for its tournaments hasn't settled, or while one of its tournaments has an open chargeback: the documents say who ran the event.

What happens to the rest of a deleted organization is planned in #676.

## The purge

`organization-document-retention.yml` calls `POST /api/v1/cron/organization-documents` daily at 03:30 UTC (11:30 MYT). Each call:

1. reads `organization_documents_due_for_purge(20)` (#1118): every document of up to 20 organizations past their date above, with documents left, no payout in flight and no open chargeback, the longest overdue first;
2. for each organization, removes the files through the Storage API (Supabase blocks deleting `storage.objects` from SQL), then deletes the rows. If storage fails, the rows stay and the next run retries, so no file is orphaned;
3. logs each organization's id and how many documents went, never the paths.

The route answers `more: true` while a full batch made progress, and the workflow keeps calling up to 10 times a run.

## Hard-deleting an organization

Organizations are soft-deleted. `organization_documents.organization_id` is `ON DELETE CASCADE`, so a hard delete drops the rows with it but not the files: remove the files first (or let the purge run), then delete the organization.

# Organization offboarding and verification-document retention

What happens to an organization's business verification documents (SSM, ROS or Sports Commissioner registration and supporting evidence) when it leaves MY Chess Tour (#669, revised in #1098).

The documents are rows in `organization_documents` pointing at files in the private `organization-documents` bucket (`users/{user_id}/org-kyb/…`). A document has no type: the reviewer reads the file. Its audit history redacts the storage path and file name.

## When the clock starts

The clock starts when the organization is soft-deleted (`organizations.deleted_at`). Its documents are purged **30 days** later, like a deleted account. There is no separate "partnership ended" stamp any more (`partnership_ended_at` and `end_organization_partnership` were dropped in #1092 and #1098), and no hold table (`organization_document_holds` is gone).

A rejected application keeps its documents until the organization is deleted, so the applicant can amend and resubmit (#582) without uploading everything again.

The purge still skips an organization while a payout to it or for its tournaments hasn't settled.

## The purge

`organization-document-retention.yml` calls `POST /api/v1/cron/organization-documents` daily at 03:30 UTC (11:30 MYT). Each call:

1. reads `organization_documents_due_for_purge(20)` (#1118): every document of up to 20 organizations deleted at least 30 days ago with documents left and no payout in flight, the longest-deleted first;
2. for each organization, removes the files through the Storage API (Supabase blocks deleting `storage.objects` from SQL), then deletes the rows. If storage fails, the rows stay and the next run retries, so no file is orphaned;
3. logs each organization's id and how many documents went, never the paths.

The route answers `more: true` while a full batch made progress, and the workflow keeps calling up to 10 times a run.

## Hard-deleting an organization

Organizations are soft-deleted. `organization_documents.organization_id` is `ON DELETE CASCADE`, so a hard delete drops the rows with it but not the files: remove the files first (or let the purge run), then delete the organization.

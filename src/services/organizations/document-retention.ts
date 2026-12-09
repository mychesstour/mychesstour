import { supabaseAdmin } from "@/services/supabase/admin";
import { DOCUMENT_BUCKET } from "@/app/api/v1/organizations/applications/application-rpc";

export const DOCUMENT_PURGE_BATCH = 20;

interface DueDocument {
  organization_id: string;
  document_id: string;
  storage_path: string;
}

export interface DocumentPurgeResult {
  organizations: number;
  documents: number;
  failed: number;
  more: boolean;
}

async function purgeOrganization(
  organizationId: string,
  documents: DueDocument[],
): Promise<number | null> {
  const { error: storageError } = await supabaseAdmin.storage
    .from(DOCUMENT_BUCKET)
    .remove(documents.map((d) => d.storage_path));
  if (storageError) {
    console.error(
      `Organization ${organizationId}: couldn't remove its ${documents.length} verification document file(s); left for the next run`,
      storageError.message,
    );
    return null;
  }

  const { error, count } = await supabaseAdmin
    .from("organization_documents")
    .delete({ count: "exact" })
    .in(
      "id",
      documents.map((d) => d.document_id),
    );
  if (error) {
    console.error(
      `Organization ${organizationId}: removed its verification document files but couldn't delete their rows; the next run retries`,
      error.message,
    );
    return null;
  }

  const purged = count ?? documents.length;
  console.info(
    `Organization ${organizationId}: purged ${purged} business verification document(s) past retention`,
  );
  return purged;
}

export async function purgeExpiredOrganizationDocuments(): Promise<DocumentPurgeResult> {
  const { data, error } = await supabaseAdmin.rpc(
    "organization_documents_due_for_purge",
    { p_limit: DOCUMENT_PURGE_BATCH },
  );
  if (error) {
    throw new Error(
      `organization_documents_due_for_purge failed: ${error.message}`,
    );
  }

  const byOrganization = new Map<string, DueDocument[]>();
  for (const row of data ?? []) {
    const documents = byOrganization.get(row.organization_id) ?? [];
    documents.push(row);
    byOrganization.set(row.organization_id, documents);
  }

  let documents = 0;
  let failed = 0;
  for (const [organizationId, due] of byOrganization) {
    const purged = await purgeOrganization(organizationId, due);
    if (purged === null) failed++;
    else documents += purged;
  }

  return {
    organizations: byOrganization.size,
    documents,
    failed,
    more:
      byOrganization.size === DOCUMENT_PURGE_BATCH &&
      failed < byOrganization.size,
  };
}

import type { Database } from "@/services/supabase/database.types";

export const APPLICATIONS_EMBED =
  "applications:organization_applications(id, status, review_note, submitted_at, reviewed_at, entity_type, registration_number, registered_name, past_tournament_refs)";

type ApplicationRow =
  Database["public"]["Tables"]["organization_applications"]["Row"];

export type OrgApplicationRecord = Pick<
  ApplicationRow,
  | "id"
  | "status"
  | "review_note"
  | "submitted_at"
  | "reviewed_at"
  | "entity_type"
  | "registration_number"
  | "registered_name"
  | "past_tournament_refs"
>;

export type ApprovalStatus = ApplicationRow["status"];

export function latestApplication<T extends { id: number }>(
  rows: T[] | null | undefined,
): T | null {
  return (rows ?? []).reduce<T | null>(
    (latest, row) => (!latest || row.id > latest.id ? row : latest),
    null,
  );
}

export interface ApplicationSummary {
  id: string;
  name: string;
  status: ApprovalStatus;
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export function toApplicationSummary(org: {
  id: string;
  name: string;
  created_at: string;
  applications: OrgApplicationRecord[];
}): ApplicationSummary {
  const application = latestApplication(org.applications);
  return {
    id: org.id,
    name: org.name,
    status: application?.status ?? "pending",
    review_note:
      application?.status === "rejected" ? application.review_note : null,
    created_at: org.created_at,
    reviewed_at: application?.reviewed_at ?? null,
  };
}

type Actor = { first_name: string | null; last_name: string | null } | null;

export interface ApplicationHistoryEntry {
  id: number;
  event: "submitted" | "resubmitted" | "approved" | "rejected";
  review_note: string | null;
  created_at: string;
  actor: Actor;
}

export function applicationHistory(
  rows: (Pick<
    ApplicationRow,
    "id" | "status" | "review_note" | "submitted_at" | "reviewed_at"
  > & { submitter: Actor; reviewer: Actor })[],
): ApplicationHistoryEntry[] {
  return [...rows]
    .sort((a, b) => a.id - b.id)
    .flatMap((row, index) => {
      const entries: ApplicationHistoryEntry[] = [
        {
          id: row.id * 2,
          event: index === 0 ? "submitted" : "resubmitted",
          review_note: null,
          created_at: row.submitted_at,
          actor: row.submitter,
        },
      ];
      if (row.status !== "pending" && row.reviewed_at) {
        entries.push({
          id: row.id * 2 + 1,
          event: row.status,
          review_note: row.review_note,
          created_at: row.reviewed_at,
          actor: row.reviewer,
        });
      }
      return entries;
    });
}

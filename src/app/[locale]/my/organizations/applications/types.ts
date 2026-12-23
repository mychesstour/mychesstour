export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface OrgApplication {
  id: string;
  name: string;
  status: ApprovalStatus;
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

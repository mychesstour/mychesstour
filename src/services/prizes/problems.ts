export type PrizeAwardState =
  | "withdrawn"
  | "rejected"
  | "awaiting"
  | "paid"
  | "failed"
  | "sending"
  | "approved";

export function prizeAwardState(award: {
  approval: string;
  status: string;
  withdrawn_at?: string | null;
}): PrizeAwardState {
  if (award.withdrawn_at) return "withdrawn";
  if (award.approval === "rejected") return "rejected";
  if (award.approval === "pending") return "awaiting";
  switch (award.status) {
    case "paid":
      return "paid";
    case "failed":
      return "failed";
    case "processing":
      return "sending";
    default:
      return "approved";
  }
}

const PRIZE_AWARD_STATE_LABEL: Record<PrizeAwardState, string> = {
  withdrawn: "Withdrawn",
  rejected: "Rejected",
  awaiting: "Awaiting review",
  paid: "Paid",
  failed: "Failed",
  sending: "Sending",
  approved: "Approved",
};

export function prizeAwardStateLabel(award: {
  approval: string;
  status: string;
  withdrawn_at?: string | null;
}): string {
  return PRIZE_AWARD_STATE_LABEL[prizeAwardState(award)];
}

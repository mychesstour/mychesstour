export interface ResendableState {
  status: string;
  processed_at: string | null;
  gateway_payout_id: number | null;
}

export function canResend(p: ResendableState): boolean {
  if (p.processed_at !== null) return false;
  if (p.status === "pending") return true;
  return p.status === "processing" && p.gateway_payout_id === null;
}

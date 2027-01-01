import type {
  TournamentFormat,
  TimeControl,
} from "@/app/[locale]/tournaments/types";
import type { RefundState } from "@/lib/refunds/state";

export type RegistrationStatus =
  | "pending_payment"
  | "confirmed"
  | "cancelled"
  | "withdrawn";

export interface PlayerRegistration {
  id: string;
  participant: { id: string; name: string } | null;
  tournament: {
    id: string;
    slug: string;
    name: string;
    /** Calendar dates ("YYYY-MM-DD"), the venue's local days. */
    start_date: string;
    end_date: string;
    /** IANA zone of the venue; the dates above are read in it. */
    timezone: string;
    venue_name: string;
    venue_state: string;
    format: TournamentFormat;
    time_control: TimeControl;
    status: string;
  };
  tier: string;
  entry_fee_cents: number | null;
  status: RegistrationStatus;
  cancellation_reason: string | null;
  created_at: string;
  confirmed_at: string | null;
  paid_with: string[];
  reschedule?: {
    old_start_date: string;
    old_end_date: string;
    new_start_date: string;
    new_end_date: string;
    choice_deadline: string;
    choice: "keep" | "refund" | null;
    open: boolean;
    refundable: boolean;
    paid_by_me: boolean;
  } | null;
  /** The refunds of this entry's fee, oldest first. */
  refunds: {
    state: RefundState;
    amount_cents: number;
    note: string | null;
    created_at: string;
    /** When the refund cleared; set exactly when state is "refunded". */
    processed_at: string | null;
  }[];
}

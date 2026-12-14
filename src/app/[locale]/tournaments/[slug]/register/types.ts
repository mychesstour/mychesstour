import type { ChessTitle } from "@/app/[locale]/tournaments/types";
import type { OkuStatus } from "@/app/[locale]/profile/types";

export interface PlayerProfile {
  gender: "male" | "female" | null;
  oku_status: OkuStatus;
  date_of_birth: string | null;
  title: ChessTitle | null;
  fide_standard_rating: number | null;
  fide_rapid_rating: number | null;
  fide_blitz_rating: number | null;
  national_rating: number | null;
  fide_id: number | null;
  mcf_id: number | null;
  nationality: string | null;
}

interface CheckoutItemRequest {
  fee_tier: string;
  participant_id?: string | null;
}

export interface RegistrationRequest {
  items: CheckoutItemRequest[];
}

type RegistrationStatus =
  | "pending_payment"
  | "failed_payment"
  | "cancelled_payment"
  | "confirmed"
  | "withdrawn";

export interface RegistrationRow {
  id: string;
  player_id: string | null;
  tournament_id: string;
  fee_tier: string;
  status: RegistrationStatus;
  registered_at: string;
  confirmed_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
}

interface CheckoutItem {
  registration_id: string;
  participant_id?: string;
}

export type CheckoutResponse = {
  data: { items: CheckoutItem[] } & (
    | { checkout_url: string; redirect_url?: never }
    | { redirect_url: string; checkout_url?: never }
  );
};

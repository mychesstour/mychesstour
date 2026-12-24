import type { EntryFee } from "@/lib/tournaments/entry-fees";

export interface TournamentFormat {
  type: string;
  system: string;
  rounds: number;
}

export interface TimeControl {
  base_minutes: number;
  increment_seconds: number;
  delay_seconds: number;
}

export type ChessTitle =
  | "GM"
  | "WGM"
  | "IM"
  | "WIM"
  | "FM"
  | "WFM"
  | "CM"
  | "WCM";

export interface Tournament {
  id: string;
  slug: string;
  name: string;
  venue: {
    name: string;
    state: string;
  };
  /** IANA timezone of the venue — the zone the dates below are read in. */
  timezone: string;
  start_date: string;
  end_date: string;
  registration_deadline: string;
  format: TournamentFormat;
  time_control?: TimeControl;
  is_fide_rated: boolean;
  is_national_rated: boolean;
  entry_fees: EntryFee[];
  max_participants: number | null;
  current_participants: number;
  status: string;
  organizer: {
    id: string;
    organization_name: string;
    links: unknown;
  } | null;
}

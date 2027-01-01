import type { AgeCutoff } from "@/lib/tournaments/age-cutoff";
import type { EntryFee } from "@/lib/tournaments/entry-fees";
import type { TournamentFormat, TimeControl, ChessTitle } from "../types";
import type { ScheduleItem } from "@/lib/tournaments/schedule";
import type { PrizeCategoryRow } from "@/lib/tournaments/prizes";

export interface Restrictions {
  max_rating?: number | null;
  min_age?: number | null;
  max_age?: number | null;
  titles?: ChessTitle[] | null;
  gender?: string | null;
  nationality?: string | null;
}

interface OrganizerDetail {
  id: string;
  name: string;
  description?: string | null;
  links?: Array<{ url: string; label: string }> | unknown;
  email: string;
  phone?: string | null;
}

export interface StartingRankPlayer {
  rank: number;
  player_id: string;
  name: string;
  title: string | null;
  fide_id: number | null;
  fide_rating_verified: boolean;
  fide_rating: number | null;
  national_rating: number | null;
  nationality: string | null;
  national_rating_id: number | null;
  gender: "male" | "female" | null;
}

export interface TournamentDetail {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  venue: {
    name: string;
    state: string;
    city?: string | null;
    country: string;
  };
  /** IANA timezone of the venue — the zone the dates below are read in. */
  timezone: string;
  start_date: string;
  end_date: string;
  registration_deadline: string;
  registration_closed_at?: string | null;
  registration_paused?: boolean;
  format: TournamentFormat;
  time_control?: TimeControl;
  is_fide_rated: boolean;
  is_national_rated: boolean;
  entry_fees: EntryFee[];
  age_cutoff: AgeCutoff | null;
  prizes?: PrizeCategoryRow[];
  restrictions?: Restrictions | null;
  schedule?: ScheduleItem[];
  max_participants: number | null;
  current_participants: number;
  status: string;
  organization: OrganizerDetail | null;
}

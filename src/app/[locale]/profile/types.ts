import type { FideRatings } from "@/lib/fide/rating";
import type { IdentityOnFile } from "@/lib/identity/document";
import type {
  NationalRatingId,
  NationalRatingIdChange,
} from "@/lib/national-ratings/ids";

export type ChessTitle =
  | "GM"
  | "WGM"
  | "IM"
  | "WIM"
  | "FM"
  | "WFM"
  | "CM"
  | "WCM";
export type Gender = "male" | "female";
import type { OkuStatus } from "@/lib/oku/status";

export type { OkuStatus };

export type PlayerProfile = IdentityOnFile & {
  id: string;
  player_id: string;
  email: string;
  first_name: string;
  last_name: string;
  avatar_url: string | null;
  date_of_birth: string | null;
  gender: Gender | null;
  nationality: string | null;
  oku_status: OkuStatus;
  oku_review_note: string | null;
  oku_prize_consent: boolean;
  fide_id: number | null;
  fide_rating_verified: boolean;
  fide_rating: FideRatings | null;
  // When fide_rating/title were last fetched from FIDE (null = never synced).
  fide_rating_updated_at: string | null;
  // Whether the stored name matched the FIDE profile at last sync (null = unchecked).
  fide_name_verified: boolean | null;
  // Raw name FIDE reported ("Last, First"), shown to admins on a mismatch.
  fide_name: string | null;
  title: ChessTitle | null;
  national_rating_ids: NationalRatingId[];
};

// Public-facing subset of a player's profile. Excludes private fields
// (email, date_of_birth) that must never be exposed publicly. Age is a computed
// integer (never the raw date_of_birth). OKU status is
// health data, so it isn't here (#1180). Age and gender are always public.
export type PublicPlayerProfile = {
  id: string;
  first_name: string;
  last_name: string;
  avatar_url: string | null;
  gender: Gender | null;
  nationality: string | null;
  age: number | null;
  fide_id: number | null;
  fide_rating: FideRatings | null;
  title: ChessTitle | null;
  national_rating_ids: NationalRatingId[];
  tournaments_joined: number;
};

export type UpdateProfilePayload = {
  date_of_birth?: string | null;
  gender?: Gender | null;
  nationality?: string | null;
  fide_id?: number | null;
  national_rating_ids?: NationalRatingIdChange[];
};

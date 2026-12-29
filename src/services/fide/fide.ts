import { matchesFideName } from "@/lib/fide/name";
import { supabaseAdmin } from "@/services/supabase/admin";
import type { ChessTitle } from "@/app/[locale]/profile/types";
import {
  startOfMonth,
  toCalendarDateInTimeZone,
} from "@/lib/tournaments/datetime";

const LICHESS_FIDE_PLAYER_URL = "https://lichess.org/api/fide/player";
const LOOKUP_TIMEOUT_MS = 8000;

export function userAgent(version = process.env.APP_VERSION): string {
  const release = version?.replace(/^v(?=\d)/, "") || "dev";
  return `MyChessTour/${release} (+https://mychesstour.com)`;
}

const CHESS_TITLES: ReadonlySet<string> = new Set<ChessTitle>([
  "GM",
  "IM",
  "FM",
  "CM",
  "WGM",
  "WIM",
  "WFM",
  "WCM",
]);

export interface LichessFidePlayer {
  id: number;
  name: string;
  federation: string;
  title?: string;
  year?: number | null;
  inactive?: number;
  standard?: number;
  rapid?: number;
  blitz?: number;
  gender?: "M" | "F";
}

export type FidePlayerStatus = "active" | "inactive";

export interface FidePlayer {
  name: string;
  federation: string | null;
  status: FidePlayerStatus;
  standard: number | null;
  rapid: number | null;
  blitz: number | null;
  title: ChessTitle | null;
}

function rating(value: number | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function title(value: string | undefined): ChessTitle | null {
  return value !== undefined && CHESS_TITLES.has(value)
    ? (value as ChessTitle)
    : null;
}

function federation(value: unknown): string | null {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value) ? value : null;
}

function isLichessFidePlayer(body: unknown): body is LichessFidePlayer {
  return (
    typeof body === "object" &&
    body !== null &&
    typeof (body as { name?: unknown }).name === "string"
  );
}

export async function fetchFidePlayer(
  fideId: number,
): Promise<FidePlayer | null> {
  if (!Number.isInteger(fideId) || fideId <= 0 || fideId > 2147483647) {
    throw new Error(`Invalid FIDE ID: ${fideId}`);
  }
  const res = await fetch(`${LICHESS_FIDE_PLAYER_URL}/${fideId}`, {
    headers: {
      Accept: "application/json",
      "User-Agent": userAgent(),
    },
    cache: "no-store",
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });

  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`FIDE player lookup failed: HTTP ${res.status}`);
  }

  const player: unknown = await res.json();
  if (!isLichessFidePlayer(player)) {
    throw new Error("FIDE player lookup returned an unexpected body");
  }
  const name = player.name.trim();
  if (!name) return null;

  return {
    name,
    federation: federation(player.federation),
    status: player.inactive ? "inactive" : "active",
    standard: rating(player.standard),
    rapid: rating(player.rapid),
    blitz: rating(player.blitz),
    title: title(player.title),
  };
}

export type FideSyncResult = "updated" | "verified" | "not_found" | "failed";

export interface FideIdHolder {
  id: string;
  first_name: string;
  last_name: string;
  fide_id: number;
  fide_rating_verified: boolean;
}

const UNIQUE_VIOLATION = "23505";

async function verifyFideId(holder: FideIdHolder): Promise<FideSyncResult> {
  const { data, error } = await supabaseAdmin
    .from("players")
    .update({ fide_rating_verified: true })
    .eq("id", holder.id)
    .eq("fide_id", holder.fide_id)
    .select("id");
  if (!error) return data.length > 0 ? "verified" : "updated";
  if (error.code === UNIQUE_VIOLATION) return "updated";
  console.error(
    `FIDE ID not verified for player ${holder.id} (fide_id ${holder.fide_id}):`,
    error.message,
  );
  return "failed";
}

export async function syncFidePlayer(
  holder: FideIdHolder,
  syncedAt: string,
): Promise<FideSyncResult> {
  const { id: playerId, fide_id: fideId } = holder;
  let player: FidePlayer | null;
  try {
    player = await fetchFidePlayer(fideId);
  } catch (error) {
    console.error(
      `FIDE fetch failed for player ${playerId} (fide_id ${fideId}):`,
      error,
    );
    return "failed";
  }

  if (!player) return "not_found";

  const ratingError = await saveFideRatings(fideId, syncedAt, player);
  if (ratingError) {
    console.error(
      `FIDE rating write failed for player ${playerId} (fide_id ${fideId}):`,
      ratingError.message,
    );
    return "failed";
  }
  if (
    holder.fide_rating_verified ||
    !matchesFideName(holder.first_name, holder.last_name, player.name)
  )
    return "updated";
  return verifyFideId(holder);
}

export async function saveFidePlayer(
  fideId: number,
  player: FidePlayer,
): Promise<{ message: string } | null> {
  const { error } = await supabaseAdmin.from("fide_players").upsert(
    {
      id: fideId,
      name: player.name,
      federation: player.federation,
      title: player.title,
      status: player.status,
    },
    { onConflict: "id" },
  );
  return error;
}

export async function saveFideRatings(
  fideId: number,
  syncedAt: string,
  player: FidePlayer,
): Promise<{ message: string } | null> {
  const playerError = await saveFidePlayer(fideId, player);
  if (playerError) return playerError;
  const { error } = await supabaseAdmin.from("fide_ratings").upsert(
    {
      id: fideId,
      month: startOfMonth(toCalendarDateInTimeZone(syncedAt)),
      standard: player.standard,
      rapid: player.rapid,
      blitz: player.blitz,
    },
    { onConflict: "id,month" },
  );
  return error;
}

export async function saveUnlistedFidePlayer(
  fideId: number,
  savedAt: string,
): Promise<{ message: string } | null> {
  const { error: playerError } = await supabaseAdmin
    .from("fide_players")
    .upsert({ id: fideId }, { onConflict: "id", ignoreDuplicates: true });
  if (playerError) return playerError;
  const { error } = await supabaseAdmin
    .from("fide_ratings")
    .upsert(
      { id: fideId, month: startOfMonth(toCalendarDateInTimeZone(savedAt)) },
      { onConflict: "id,month", ignoreDuplicates: true },
    );
  return error;
}

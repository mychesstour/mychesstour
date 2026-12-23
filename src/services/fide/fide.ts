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

function isLichessFidePlayer(body: unknown): body is LichessFidePlayer {
  return (
    typeof body === "object" &&
    body !== null &&
    typeof (body as { name?: unknown }).name === "string"
  );
}

function nameTokens(value: string): string[] {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function matchesFideName(
  firstName: string,
  lastName: string,
  fideName: string,
): boolean {
  const fideSet = new Set(nameTokens(fideName));
  if (fideSet.size === 0) return false;
  const stored = [...nameTokens(firstName), ...nameTokens(lastName)];
  if (stored.length === 0) return false;
  return stored.every((token) => fideSet.has(token));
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
    status: player.inactive ? "inactive" : "active",
    standard: rating(player.standard),
    rapid: rating(player.rapid),
    blitz: rating(player.blitz),
    title: title(player.title),
  };
}

export type FideSyncResult = "updated" | "not_found" | "failed";

export async function syncFidePlayer(
  playerId: string,
  fideId: number,
  firstName: string,
  lastName: string,
  syncedAt: string,
): Promise<FideSyncResult> {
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

  const { error } = await supabaseAdmin
    .from("player_profiles")
    .update(fideNameCheck(player, firstName, lastName, syncedAt))
    .eq("id", playerId);

  if (error) {
    console.error(
      `FIDE sync write failed for player ${playerId}:`,
      error.message,
    );
    return "failed";
  }
  return "updated";
}

export async function saveFidePlayer(
  fideId: number,
  player: FidePlayer,
): Promise<{ message: string } | null> {
  const { error } = await supabaseAdmin.from("fide_players").upsert(
    {
      id: fideId,
      name: player.name,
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
      fide_id: fideId,
      month: startOfMonth(toCalendarDateInTimeZone(syncedAt)),
      standard_rating: player.standard,
      rapid_rating: player.rapid,
      blitz_rating: player.blitz,
      title: player.title,
    },
    { onConflict: "fide_id,month" },
  );
  return error;
}

export function fideNameCheck(
  player: FidePlayer,
  firstName: string,
  lastName: string,
  syncedAt: string,
) {
  return {
    fide_rating_synced_at: syncedAt,
    fide_name_verified: matchesFideName(firstName, lastName, player.name),
    fide_verified_name: player.name,
  };
}

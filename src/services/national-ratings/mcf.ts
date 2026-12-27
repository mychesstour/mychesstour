import { readFirstSheet, type XlsCell } from "./xls";

export const MCF_RATING_LIST_URL =
  "https://rating.malaysiachess.my/api/mcfratinglist.ashx";

const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_DB_INTEGER = 2147483647;
const MAX_NAME_LENGTH = 255;
const MAX_RATING = 4000;

export interface NationalListPlayer {
  id: number;
  name: string;
  rating: number | null;
}

export interface NationalList {
  players: NationalListPlayer[];
  skipped: number;
}

function toInteger(cell: XlsCell | undefined): number | null {
  const text = String(cell ?? "").trim();
  return /^\d+$/.test(text) ? Number(text) : null;
}

export function parseMcfRatingList(file: Uint8Array): NationalList {
  const [header = [], ...rows] = readFirstSheet(file);
  const columnOf = (name: string): number => {
    const index = header.findIndex(
      (cell) =>
        String(cell ?? "")
          .trim()
          .toLowerCase() === name,
    );
    if (index === -1) throw new Error(`MCF rating list has no ${name} column`);
    return index;
  };
  const idColumn = columnOf("id_no");
  const nameColumn = columnOf("name");
  const ratingColumn = columnOf("rtg_nat");

  const players = new Map<number, NationalListPlayer>();
  let skipped = 0;
  for (const row of rows) {
    const id = toInteger(row[idColumn]);
    const name = String(row[nameColumn] ?? "")
      .trim()
      .replace(/\s+/g, " ");
    const rating = toInteger(row[ratingColumn]);
    if (
      id === null ||
      id === 0 ||
      id > MAX_DB_INTEGER ||
      name === "" ||
      name.length > MAX_NAME_LENGTH ||
      rating === null ||
      rating > MAX_RATING
    ) {
      skipped++;
      continue;
    }
    players.set(id, { id, name, rating: rating === 0 ? null : rating });
  }
  if (players.size === 0) throw new Error("MCF rating list has no players");
  return { players: [...players.values()], skipped };
}

export async function fetchMcfRatingList(): Promise<NationalList> {
  const res = await fetch(MCF_RATING_LIST_URL, {
    cache: "no-store",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`MCF rating list download failed: HTTP ${res.status}`);
  }
  return parseMcfRatingList(new Uint8Array(await res.arrayBuffer()));
}

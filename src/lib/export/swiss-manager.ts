import type { RosterEntry } from "@/services/registrations/roster";
import { fideFederationCode } from "@/lib/reference/fide-federations";
import type { Row } from "./spreadsheet";

const NAME_MAX = 32;

const HEADER = [
  "ID_No",
  "Name",
  "Sex",
  "Fed",
  "Clubnumber",
  "ClubName",
  "Birthday",
  "Rtg_Nat",
  "Fide_No",
  "Rtg_Int",
  "Title",
  "K",
  "Group",
];

function playerName(entry: RosterEntry): string {
  const name = [entry.last_name, entry.first_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ");
  return Array.from(name).slice(0, NAME_MAX).join("").trimEnd();
}

function idNumbers(entries: RosterEntry[]): (string | number | null)[] {
  const holders = new Map<number, number>();
  for (const { national_rating_id: id } of entries) {
    if (id !== null) holders.set(id, (holders.get(id) ?? 0) + 1);
  }
  return entries.map((entry) => {
    const id = entry.national_rating_id;
    const isTheirs =
      id !== null && (entry.national_rating_verified || holders.get(id) === 1);
    return isTheirs ? id : entry.mct_id;
  });
}

export function swissManagerRows(entries: RosterEntry[]): Row[] {
  const players = entries.filter(
    (entry) => entry.status === "confirmed" && !entry.charged_back,
  );
  const ids = idNumbers(players);
  return [
    HEADER,
    ...players.map(
      (entry, i): Row => [
        ids[i],
        playerName(entry),
        entry.gender === "female" ? "f" : null,
        entry.fide_federation ?? fideFederationCode(entry.nationality),
        null,
        null,
        entry.date_of_birth?.replaceAll("-", ""),
        entry.national_rating ?? 0,
        entry.fide_id,
        entry.fide_rating ?? 0,
        entry.title,
        null,
        entry.is_oku ? "OKU" : null,
      ],
    ),
  ];
}

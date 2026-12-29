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

export function swissManagerRows(entries: RosterEntry[]): Row[] {
  return [
    HEADER,
    ...entries
      .filter((entry) => entry.status === "confirmed" && !entry.charged_back)
      .map(
        (entry): Row => [
          entry.national_rating_id,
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

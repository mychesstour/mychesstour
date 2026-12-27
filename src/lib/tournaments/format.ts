const TIME_CONTROL_CATEGORIES = ["classical", "rapid", "blitz"] as const;
type TimeControlCategory = (typeof TIME_CONTROL_CATEGORIES)[number];

const PAIRING_SYSTEMS = ["swiss", "round_robin", "knockout"] as const;
type PairingSystem = (typeof PAIRING_SYSTEMS)[number];

const PAIRING_SYSTEM_LABELS: Record<PairingSystem, string> = {
  swiss: "Swiss",
  round_robin: "Round Robin",
  knockout: "Knockout",
};

export const FORMAT_COLUMN_KEYS = ["time_control_category", "format"] as const;
export const TIME_CONTROL_COLUMN_KEYS = [
  "base_minutes",
  "increment_seconds",
  "delay_seconds",
] as const;

export interface FormatColumns {
  time_control_category: TimeControlCategory | null;
  format: PairingSystem | null;
}

export interface TimeControlColumns {
  base_minutes: number;
  increment_seconds: number;
  delay_seconds: number;
}

export function formatOf(row: {
  time_control_category: string | null;
  rounds: number | null;
  format: string | null;
}): {
  type: string;
  system: string;
  rounds: number;
} {
  return {
    type: row.time_control_category ?? "",
    system: row.format ?? "",
    rounds: row.rounds ?? 0,
  };
}

export function timeControlOf(row: TimeControlColumns): TimeControlColumns {
  return {
    base_minutes: row.base_minutes,
    increment_seconds: row.increment_seconds,
    delay_seconds: row.delay_seconds,
  };
}

export function timeControlFitsCategory(
  category: string | null | undefined,
  baseMinutes: number,
  incrementSeconds: number,
): boolean {
  if (!category || baseMinutes === 0) return true;
  const total = baseMinutes + incrementSeconds;
  if (category === "blitz") return total <= 10;
  if (category === "rapid") return total > 10 && total < 60;
  if (category === "classical") return total >= 60;
  return true;
}

export function pairingSystemLabel(system: string | null | undefined): string {
  if (!system) return "";
  return PAIRING_SYSTEM_LABELS[system as PairingSystem] ?? system;
}

function enumValue<T extends string>(
  values: readonly T[],
  raw: unknown,
): T | null | undefined {
  if (raw == null) return null;
  if (typeof raw !== "string") return undefined;
  const key = raw.trim().toLowerCase().replace(/\s+/g, "_");
  if (!key) return null;
  return values.find((v) => v === key);
}

function smallint(raw: unknown, min: number): number | null | undefined {
  if (raw == null || raw === "") return null;
  if (typeof raw !== "number" || !Number.isInteger(raw)) return undefined;
  return raw >= min && raw <= 32767 ? raw : undefined;
}

export function formatColumnsFromInput(input: {
  type?: unknown;
  system?: unknown;
}): FormatColumns | null {
  const time_control_category = enumValue(TIME_CONTROL_CATEGORIES, input.type);
  const format = enumValue(PAIRING_SYSTEMS, input.system);
  if (time_control_category === undefined || format === undefined) {
    return null;
  }
  return { time_control_category, format };
}

export function roundsFromInput(raw: unknown): number | null | undefined {
  return raw === 0 ? null : smallint(raw, 1);
}

export function maxParticipantsFromInput(
  raw: unknown,
): number | null | undefined {
  return smallint(raw, 2);
}

export function timeControlColumnsFromInput(input: {
  base_minutes?: unknown;
  increment_seconds?: unknown;
  delay_seconds?: unknown;
}): TimeControlColumns | null {
  const base = smallint(input.base_minutes, 0);
  const increment = smallint(input.increment_seconds, 0);
  const delay = smallint(input.delay_seconds, 0);
  if (base === undefined || increment === undefined || delay === undefined) {
    return null;
  }
  return {
    base_minutes: base ?? 0,
    increment_seconds: increment ?? 0,
    delay_seconds: delay ?? 0,
  };
}

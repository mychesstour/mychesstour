const FORMAT_TYPES = ["classical", "rapid", "blitz"] as const;
type FormatType = (typeof FORMAT_TYPES)[number];

const PAIRING_SYSTEMS = ["swiss", "round_robin", "knockout"] as const;
type PairingSystem = (typeof PAIRING_SYSTEMS)[number];

const PAIRING_SYSTEM_LABELS: Record<PairingSystem, string> = {
  swiss: "Swiss",
  round_robin: "Round Robin",
  knockout: "Knockout",
};

export const FORMAT_COLUMN_KEYS = [
  "format_type",
  "rounds",
  "pairing_system",
] as const;
export const TIME_CONTROL_COLUMN_KEYS = [
  "base_minutes",
  "increment_seconds",
  "delay_seconds",
] as const;

export interface FormatColumns {
  format_type: FormatType | null;
  rounds: number | null;
  pairing_system: PairingSystem | null;
}

export interface TimeControlColumns {
  base_minutes: number;
  increment_seconds: number;
  delay_seconds: number;
}

export function formatOf(row: {
  format_type: string | null;
  rounds: number | null;
  pairing_system: string | null;
}): {
  type: string;
  system: string;
  rounds: number;
} {
  return {
    type: row.format_type ?? "",
    system: row.pairing_system ?? "",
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
  rounds?: unknown;
}): FormatColumns | null {
  const format_type = enumValue(FORMAT_TYPES, input.type);
  const pairing_system = enumValue(PAIRING_SYSTEMS, input.system);
  const rounds = input.rounds === 0 ? null : smallint(input.rounds, 1);
  if (
    format_type === undefined ||
    pairing_system === undefined ||
    rounds === undefined
  ) {
    return null;
  }
  return { format_type, rounds, pairing_system };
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

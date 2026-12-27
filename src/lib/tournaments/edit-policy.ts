import type { ErrorKey } from "@/i18n/api-locale";
import { getTournamentDateState } from "@/lib/tournaments/datetime";
import {
  prizesOnlyImproved,
  type PrizeCategoryInput,
} from "@/lib/tournaments/prizes";

export type EditStage =
  | "draft"
  | "published"
  | "paid"
  | "ongoing"
  | "completed"
  | "cancelled";

const STAGE_ORDER = [
  "draft",
  "published",
  "paid",
  "ongoing",
  "completed",
] as const satisfies readonly EditStage[];

type OrderedStage = (typeof STAGE_ORDER)[number];

export type EditableField =
  | "name"
  | "description"
  | "venue_name"
  | "venue_city"
  | "venue_state"
  | "venue_country"
  | "start_date"
  | "end_date"
  | "registration_deadline"
  | "format"
  | "rounds"
  | "time_control"
  | "is_fide_rated"
  | "is_national_rated"
  | "restrictions"
  | "entry_fees"
  | "prizes"
  | "max_participants"
  | "commission_rate"
  | "beneficiary"
  | "schedule";

const LOCKS_AT: Record<EditableField, OrderedStage> = {
  commission_rate: "published",

  entry_fees: "paid",
  beneficiary: "paid",

  start_date: "paid",
  end_date: "paid",
  venue_country: "paid",
  venue_state: "paid",

  format: "paid",
  time_control: "paid",
  is_fide_rated: "paid",
  is_national_rated: "paid",
  restrictions: "paid",

  name: "ongoing",
  venue_name: "ongoing",
  venue_city: "ongoing",
  registration_deadline: "ongoing",
  prizes: "ongoing",
  max_participants: "ongoing",
  rounds: "ongoing",
  schedule: "ongoing",
  description: "ongoing",
};

const INCREASE_ONLY_FROM: Partial<Record<EditableField, OrderedStage>> =
  {
    registration_deadline: "published",
    max_participants: "paid",
    prizes: "paid",
  };

export const EDITABLE_FIELDS = Object.keys(LOCKS_AT) as EditableField[];

export function isFieldEditable(
  field: EditableField,
  stage: EditStage,
): boolean {
  if (stage === "cancelled") return false;
  return STAGE_ORDER.indexOf(stage) < STAGE_ORDER.indexOf(LOCKS_AT[field]);
}

export function isIncreaseOnly(
  field: EditableField,
  stage: EditStage,
): boolean {
  const from = INCREASE_ONLY_FROM[field];
  if (from === undefined || !isFieldEditable(field, stage)) return false;
  return (
    STAGE_ORDER.indexOf(stage as OrderedStage) >= STAGE_ORDER.indexOf(from)
  );
}

const NO_LIMIT = Infinity;

function limitOf(value: unknown): number {
  if (value === null) return NO_LIMIT;
  return typeof value === "number" ? value : NaN;
}

export function isChangeAllowed(
  field: EditableField,
  stage: EditStage,
  before: unknown,
  after: unknown,
): boolean {
  if (!isFieldEditable(field, stage)) return false;
  if (!isIncreaseOnly(field, stage)) return true;
  if (field === "registration_deadline") {
    return Date.parse(String(after)) >= Date.parse(String(before));
  }
  if (field === "prizes") {
    return prizesOnlyImproved(
      before as PrizeCategoryInput[],
      after as PrizeCategoryInput[],
    );
  }
  return limitOf(after) > limitOf(before);
}

export function lockedFields(stage: EditStage): EditableField[] {
  return EDITABLE_FIELDS.filter((f) => !isFieldEditable(f, stage));
}

export function canEditAnything(stage: EditStage): boolean {
  return EDITABLE_FIELDS.some((f) => isFieldEditable(f, stage));
}

export function needsPaymentCheck(stage: EditStage): boolean {
  return stage === "published";
}

interface StageInput {
  status: string;
  startDate: string | null;
  endDate: string | null;
  today: string;
  hasPaidRegistration: boolean;
}

export function resolveEditStage({
  status,
  startDate,
  endDate,
  today,
  hasPaidRegistration,
}: StageInput): EditStage {
  if (status === "draft") return "draft";
  if (status === "cancelled") return "cancelled";

  const dateState = getTournamentDateState(startDate, endDate, today);
  if (dateState === "completed") return "completed";
  if (dateState === "ongoing") return "ongoing";
  return hasPaidRegistration ? "paid" : "published";
}

const LOCK_REASON: Partial<Record<EditStage, ErrorKey>> = {
  paid: "lockPaid",
  ongoing: "lockOngoing",
  completed: "lockCompleted",
  cancelled: "lockCancelled",
};

export function refusalKey(
  stage: EditStage,
  refused: readonly EditableField[],
): ErrorKey | null {
  if (stage === "published" || stage === "paid") {
    if (refused.every((f) => f === "registration_deadline")) {
      return "deadlineOnlyLater";
    }
    if (refused.every((f) => f === "prizes")) return "prizesOnlyImprove";
  }
  return lockReasonKey(stage);
}

export function lockReasonKey(stage: EditStage): ErrorKey | null {
  return LOCK_REASON[stage] ?? null;
}

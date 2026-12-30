import type { EntryFeeTier } from "@/lib/tournaments/entry-fees";
import {
  specialWithoutPlacings,
  type PrizeInput,
} from "@/lib/tournaments/prizes";
import {
  countItemsOutsideDates,
  type ScheduleItem,
} from "@/lib/tournaments/schedule";
import { errorText } from "@/i18n/api-locale";

export interface PublishableTournament {
  name: string | null;
  venue_name: string | null;
  venue_state: string | null;
  venue_city: string | null;
  start_date: string | null;
  end_date: string | null;
  registration_deadline: string | null;
  time_control_category: string | null;
  rounds: number | null;
  format: string | null;
  base_minutes: number | null;
  max_participants: number | null;
  entry_fees: readonly { tier: EntryFeeTier }[] | null;
  prizes: readonly { prizes: readonly PrizeInput[] }[] | null;
  schedule?: ScheduleItem[] | null;
}

interface PublishValidationOptions {
  today: string;
  now: string;
  requireFutureStartDate?: boolean;
  requireFutureDeadline?: boolean;
}

export function validatePublishable(
  t: PublishableTournament,
  {
    today,
    now,
    requireFutureStartDate = true,
    requireFutureDeadline = true,
  }: PublishValidationOptions,
): string[] {
  const errors: string[] = [];

  if (!t.name?.trim()) {
    errors.push(errorText("tournamentNameRequired"));
  }
  if (!t.venue_name?.trim()) {
    errors.push(errorText("publishVenueNameRequired"));
  }
  if (!t.venue_state?.trim()) {
    errors.push(errorText("publishVenueStateRequired"));
  }
  if (!t.venue_city?.trim()) {
    errors.push(errorText("publishVenueCityRequired"));
  }

  if (!t.start_date || (requireFutureStartDate && t.start_date <= today)) {
    errors.push(errorText("publishStartDateFuture"));
  }
  if (!t.end_date) {
    errors.push(errorText("publishEndDateRequired"));
  }
  if (
    !t.registration_deadline ||
    (requireFutureDeadline &&
      new Date(t.registration_deadline).getTime() <= new Date(now).getTime())
  ) {
    errors.push(errorText("publishDeadlineFuture"));
  }

  if (
    t.schedule &&
    t.start_date &&
    t.end_date &&
    countItemsOutsideDates(t.schedule, {
      startDate: t.start_date,
      endDate: t.end_date,
    }) > 0
  ) {
    errors.push(errorText("publishScheduleOutside"));
  }

  if (!t.time_control_category) {
    errors.push(errorText("publishTimeControlRequired"));
  }
  if (!t.format) {
    errors.push(errorText("publishFormatRequired"));
  }
  if (!t.rounds || t.rounds < 1) {
    errors.push(errorText("publishRoundsMin"));
  }

  if (!t.base_minutes || t.base_minutes < 1) {
    errors.push(errorText("publishBaseTimeRequired"));
  }

  if (t.max_participants !== null && t.max_participants < 2) {
    errors.push(errorText("maxParticipantsInvalid"));
  }

  if (!t.entry_fees?.some((f) => f.tier === "standard")) {
    errors.push(errorText("publishStandardFeeRequired"));
  }

  if (t.schedule !== undefined && !t.schedule?.length) {
    errors.push(errorText("publishScheduleRequired"));
  }

  if (specialWithoutPlacings(t.prizes)) {
    errors.push(errorText("prizeStructure"));
  }

  return errors;
}

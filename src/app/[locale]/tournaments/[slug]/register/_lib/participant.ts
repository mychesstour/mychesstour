import {
  getDependent,
  listDependents,
  type DependentView,
} from "@/services/guardianship/dependents";
import { minorAgeOut } from "@/lib/guardianship/age-out";
import { lookupAppPlayerId } from "@/services/supabase/identity";
import {
  formatCalendarDate,
  getTodayInTimeZone,
} from "@/lib/tournaments/datetime";

export interface RegisterParticipant {
  id: string;
  firstName: string;
  name: string;
  isSelf: boolean;
}

interface ParticipantOption {
  id: string;
  name: string;
  isSelf: boolean;
  disabled: boolean;
}

export type ParticipantChoice =
  | {
      ok: true;
      participants: RegisterParticipant[];
      options: ParticipantOption[];
      selected: RegisterParticipant | null;
    }
  | { ok: false; error: unknown };

import { translatorFor } from "@/i18n/translator";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/locales";

const selfParticipant = (playerId: string): RegisterParticipant => ({
  id: playerId,
  firstName: "You",
  name: "Myself",
  isSelf: true,
});

const fullName = (d: Pick<DependentView, "first_name" | "last_name">) =>
  `${d.first_name} ${d.last_name}`;

const nameKey = (d: Pick<DependentView, "first_name" | "last_name">) =>
  fullName(d).trim().toLowerCase().replace(/\s+/g, " ");

function distinctName(
  dependent: DependentView,
  sharesName: boolean,
  locale: Locale,
): string {
  return sharesName && dependent.date_of_birth
    ? translatorFor(locale)("Register.bornOn", {
        name: fullName(dependent),
        date: formatCalendarDate(dependent.date_of_birth, undefined, locale),
      })
    : fullName(dependent);
}

export async function loadRegisterParticipants(
  userId: string,
  requested: string | undefined,
  today: string = getTodayInTimeZone(),
  locale: Locale = DEFAULT_LOCALE,
): Promise<ParticipantChoice> {
  const [selfPlayerId, dependents] = await Promise.all([
    lookupAppPlayerId(userId),
    listDependents(userId),
  ]);
  if (!dependents.ok) return { ok: false, error: dependents.error };
  if (!selfPlayerId) {
    return { ok: false, error: new Error("the caller has no player row") };
  }

  const nameCounts = new Map<string, number>();
  for (const d of dependents.data) {
    nameCounts.set(nameKey(d), (nameCounts.get(nameKey(d)) ?? 0) + 1);
  }

  const self = selfParticipant(selfPlayerId);
  const participants: RegisterParticipant[] = [self];
  const options: ParticipantOption[] = [
    { id: self.id, name: self.name, isSelf: true, disabled: false },
  ];
  for (const d of dependents.data) {
    const agedOut = minorAgeOut(d, today).state === "grace";
    const name = distinctName(d, (nameCounts.get(nameKey(d)) ?? 0) > 1, locale);
    options.push({ id: d.id, name, isSelf: false, disabled: agedOut });
    if (agedOut) continue;
    participants.push({
      id: d.id,
      firstName: d.first_name,
      name,
      isSelf: false,
    });
  }

  const wanted = requested ?? selfPlayerId;
  return {
    ok: true,
    participants,
    options,
    selected: participants.find((p) => p.id === wanted) ?? null,
  };
}

export async function resolveReturnParticipant(
  userId: string,
  requested: string | undefined,
): Promise<RegisterParticipant | null> {
  const selfPlayerId = await lookupAppPlayerId(userId);
  if (!selfPlayerId) return null;
  if (!requested || requested === selfPlayerId) {
    return selfParticipant(selfPlayerId);
  }
  const dependent = await getDependent(userId, requested);
  if (!dependent.ok || !dependent.data) return selfParticipant(selfPlayerId);
  return {
    id: dependent.data.id,
    firstName: dependent.data.first_name,
    name: fullName(dependent.data),
    isSelf: false,
  };
}

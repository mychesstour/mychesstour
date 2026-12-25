import type { EntryFee } from "@/lib/tournaments/entry-fees";
import { redirect, notFound } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { GET as getOrgDashboard } from "@/app/api/v1/organizations/[orgId]/dashboard/route";
import { GET as getOrgTournament } from "@/app/api/v1/organizations/[orgId]/tournaments/[id]/route";
import { callRoute } from "@/lib/http/call-route";
import { pairingSystemLabel } from "@/lib/tournaments/format";
import {
  getAuthClaims,
  hasOrgPermission,
} from "@/services/supabase/permission";
import { TournamentWizardProvider } from "@/app/[locale]/my/organizations/[orgId]/tournaments/create/_components/TournamentWizardContext";
import type { ScheduleItem } from "@/lib/tournaments/schedule";
import { toScheduleRows } from "@/app/[locale]/my/organizations/[orgId]/tournaments/create/_components/schedule";
import type {
  PersistedRestriction,
  PersistedState,
} from "@/app/[locale]/my/organizations/[orgId]/tournaments/create/types";
import WizardShell from "@/app/[locale]/my/organizations/[orgId]/tournaments/create/_components/WizardShell";
import { fromPersistedRestrictions } from "@/app/[locale]/my/organizations/[orgId]/tournaments/create/_components/restrictions";
import { fromEntryFees } from "@/app/[locale]/my/organizations/[orgId]/tournaments/create/_components/entryFees";
import {
  getTodayInTimeZone,
  resolveTimeZone,
  toLocalDateTimeInput,
} from "@/lib/tournaments/datetime";
import {
  canEditAnything,
  resolveEditStage,
  type EditStage,
} from "@/lib/tournaments/edit-policy";
import { fixedTerms } from "@/lib/commission/terms";
import { loadCommissionTerms } from "@/services/commission/schedule";
import { loadOrganizationPlan } from "@/services/organizations/pricing-plan";
import { DEFAULT_COUNTRY_CODE } from "@/lib/tournaments/venues";
import {
  isPrizeFundingSource,
  type PrizesJson,
} from "@/lib/tournaments/prize-funding";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Wizard");
  return { title: t("editMetaTitle"), description: t("editMetaDescription") };
}

interface TournamentForEdit {
  id: string;
  name: string;
  description: string | null;
  status: string;
  start_date: string | null;
  end_date: string | null;
  registration_deadline: string | null;
  venue: {
    name: string | null;
    state: string | null;
    city?: string | null;
    country?: string | null;
  };
  timezone: string;
  format: { type?: string; system?: string; rounds?: number } | null;
  time_control: {
    base_minutes?: number;
    increment_seconds?: number;
    delay_seconds?: number;
  } | null;
  is_fide_rated: boolean;
  is_national_rated: boolean;
  max_participants: number | null;
  commission_rate: number | null;
  commission_min_cents: number | null;
  entry_fees: EntryFee[] | null;
  prizes: PrizesJson | null;
  restrictions: PersistedRestriction[] | null;
  schedule?: ScheduleItem[];
  beneficiary: {
    organization_id: string;
    name: string | null;
    accepted: boolean;
  } | null;
  /**
   * A registration payment has settled. From the manage-data loader, which
   * asks the same helper the PATCH route does (hasPaidRegistration).
   */
  has_paid_registration: boolean;
}

async function fetchTournamentForEdit(
  orgId: string,
  id: string,
): Promise<TournamentForEdit | null> {
  try {
    const res = await callRoute(
      getOrgTournament,
      `/api/v1/organizations/${orgId}/tournaments/${id}`,
      { orgId, id },
    );
    if (!res.ok) return null;
    const json = await res.json();
    if (!json.data?.tournament) return null;
    return {
      ...json.data.tournament,
      has_paid_registration: json.data.hasPaidRegistration === true,
    } as TournamentForEdit;
  } catch {
    return null;
  }
}

/** Where the tournament is in its life, which decides what can still change. */
function editStageOf(t: TournamentForEdit): EditStage {
  return resolveEditStage({
    status: t.status,
    startDate: t.start_date,
    endDate: t.end_date,
    today: getTodayInTimeZone(resolveTimeZone(t.timezone)),
    hasPaidRegistration: t.has_paid_registration,
  });
}

function buildInitialData(t: TournamentForEdit): PersistedState {
  // Times come back as instants; the organizer edits them at the venue's wall
  // clock, which is the one they entered — not the clock of whoever is editing.
  //
  // Hydrated from the stored column rather than re-derived from country/state,
  // so a row whose venue predates the current picklist still reads back in the
  // zone it was actually entered in. Saving re-derives it.
  const timeZone = resolveTimeZone(t.timezone);

  const basicInfoData = {
    name: t.name,
    description: t.description ?? "",
    venueName: t.venue.name ?? "",
    venueState: t.venue.state ?? "",
    venueCity: t.venue.city ?? "",
    venueCountry: t.venue.country ?? DEFAULT_COUNTRY_CODE,
  };

  const restrictions = fromPersistedRestrictions(t.restrictions ?? []);

  const formatData = {
    formatType: t.format?.type
      ? t.format.type.charAt(0).toUpperCase() + t.format.type.slice(1)
      : "",
    system: pairingSystemLabel(t.format?.system),
    rounds: t.format?.rounds ?? ("" as const),
    baseTime: t.time_control?.base_minutes ?? ("" as const),
    increment: t.time_control?.increment_seconds ?? 0,
    delay: t.time_control?.delay_seconds ?? 0,
    startDate: t.start_date ?? "",
    endDate: t.end_date ?? "",
    registrationDeadline: t.registration_deadline
      ? toLocalDateTimeInput(t.registration_deadline, timeZone)
      : "",
    maxParticipants: t.max_participants ?? ("" as const),
    fideRated: t.is_fide_rated,
    mcfRated: t.is_national_rated,
    restrictions,
    schedule: toScheduleRows(t.schedule ?? [], timeZone),
  };

  const feesData = fromEntryFees(t.entry_fees, timeZone);

  const prizeCategories = (t.prizes?.categories ?? []).map((cat, ci) => ({
    id: `cat-${ci}`,
    name: cat.name ?? "",
    prizes: (cat.entries ?? []).map((e, ei) => ({
      id: `prize-${ci}-${ei}`,
      placement: e.place ?? "",
      amount: (e.amount_cents ?? 0) / 100,
    })),
    // Tournaments created before funding was declarable have no `funding`;
    // they hydrate as unselected and must pick a source before re-publishing.
    fundingSource: isPrizeFundingSource(cat.funding?.source)
      ? cat.funding.source
      : ("" as const),
    funderName: cat.funding?.funder_name ?? "",
  }));

  const specialPrizes = (t.prizes?.special ?? []).map((sp, si) => ({
    id: `sp-${si}`,
    name: sp.name ?? "",
    amount: (sp.amount_cents ?? 0) / 100,
    fundingSource: isPrizeFundingSource(sp.funding?.source)
      ? sp.funding.source
      : ("" as const),
    funderName: sp.funding?.funder_name ?? "",
  }));

  const prizesData = {
    categories: prizeCategories,
    specialPrizes,
  };

  const payoutData = {
    beneficiaryOrgId: t.beneficiary?.organization_id ?? null,
    beneficiaryOrgName: t.beneficiary?.name ?? "",
    savedBeneficiaryOrgId: t.beneficiary?.organization_id ?? null,
    accepted: t.beneficiary?.accepted ?? false,
  };

  return {
    basicInfoData,
    formatData,
    feesData,
    prizesData,
    payoutData,
    tournamentId: t.id,
    currentStepIndex: 0,
    completedSteps: [],
  };
}

async function fetchOrgName(orgId: string): Promise<string> {
  const fallback = (await getTranslations("OrgMembers"))("fallbackOrgName");
  try {
    const res = await callRoute(
      getOrgDashboard,
      `/api/v1/organizations/${orgId}/dashboard`,
      { orgId },
    );
    if (!res.ok) return fallback;
    const json = await res.json();
    return (json.data?.organization?.name as string) ?? fallback;
  } catch {
    return fallback;
  }
}

export default async function EditTournamentPage({
  params,
}: {
  params: Promise<{ orgId: string; id: string }>;
}) {
  const { orgId, id } = await params;

  const claims = await getAuthClaims();

  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const [tournament, orgName, canNominate] = await Promise.all([
    fetchTournamentForEdit(orgId, id),
    fetchOrgName(orgId),
    hasOrgPermission(orgId, "payout.beneficiary.nominate"),
  ]);

  if (!tournament) {
    notFound();
  }

  const editStage = editStageOf(tournament);

  // An ended or cancelled tournament has nothing left to edit; the manage page
  // doesn't link here, but a bookmarked URL still can.
  if (!canEditAnything(editStage)) {
    redirect(await localePath(`/my/organizations/${orgId}/tournaments/${id}`));
  }

  const initialData = buildInitialData(tournament);
  const commission =
    typeof tournament.commission_rate === "number"
      ? fixedTerms(
          tournament.commission_rate,
          tournament.commission_min_cents ?? 0,
        )
      : await loadCommissionTerms(await loadOrganizationPlan(orgId));

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <TournamentWizardProvider
        orgId={orgId}
        initialData={initialData}
        storageKeySuffix={`edit-${id}`}
        excludeId={id}
        canNominate={canNominate}
        editStage={editStage}
        savedCapacity={tournament.max_participants}
        commission={commission}
      >
        <WizardShell
          orgId={orgId}
          orgName={orgName}
          title={(await getTranslations("Wizard"))("editTitle")}
          redirectPath={`/my/organizations/${orgId}/tournaments/${id}`}
          mode="edit"
          status={tournament.status}
        />
      </TournamentWizardProvider>
    </div>
  );
}

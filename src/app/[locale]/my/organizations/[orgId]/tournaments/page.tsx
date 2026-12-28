import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { localePath } from "@/i18n/server";
import NavBar from "@/components/NavBar";
import { GET as listTournaments } from "@/app/api/v1/organizations/[orgId]/tournaments/route";
import { callRoute } from "@/lib/http/call-route";
import {
  organizerListQuery,
  parseOrganizerListFilters,
  type OrganizerTournamentPage,
} from "@/lib/tournaments/organizer-list";
import { getAuthClaims } from "@/services/supabase/permission";
import TournamentListView from "./_components/TournamentListView";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrgTournaments");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default async function OrganizerTournamentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { orgId } = await params;
  if (!(await getAuthClaims())) {
    redirect(await localePath("/auth/login"));
  }

  const filters = parseOrganizerListFilters(await searchParams);
  const res = await callRoute(
    listTournaments,
    `/api/v1/organizations/${orgId}/tournaments${organizerListQuery(filters)}`,
    { orgId },
  );
  if (res.status >= 400 && res.status < 500) notFound();
  const result: OrganizerTournamentPage | null = res.ok
    ? (await res.json()).data
    : null;

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <TournamentListView orgId={orgId} filters={filters} result={result} />
    </div>
  );
}

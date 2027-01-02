import { redirect } from "next/navigation";
import type { Metadata } from "next";
import {
  getAuthClaims,
  hasGlobalPermission,
} from "@/services/supabase/permission";
import { loadAdminTournaments } from "@/services/tournaments/admin-list";
import TournamentsList from "./_components/TournamentsList";
import { listHref, parseFilters, type SearchParams } from "./filters";

export const metadata: Metadata = {
  title: "Tournaments",
  description: "Every tournament on the platform.",
};

export default async function AdminTournamentsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  if (!(await getAuthClaims())) {
    redirect("/auth/login");
  }
  if (!(await hasGlobalPermission("platform.tournament.read"))) {
    redirect("/");
  }

  const filters = parseFilters(await searchParams);
  const result = await loadAdminTournaments(filters);

  if (result.kind === "past_end") {
    redirect(listHref({ ...filters, page: 1 }));
  }

  return (
    <TournamentsList
      filters={filters}
      result={result.kind === "ok" ? result : null}
    />
  );
}

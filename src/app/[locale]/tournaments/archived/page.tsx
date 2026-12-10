import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { NOINDEX } from "@/lib/seo/indexing";
import { parseArchiveFilters } from "@/lib/tournaments/archive-filters";
import { searchArchivedTournaments } from "@/services/tournaments/archive";
import { logInternalError } from "@/lib/http/internal-error";
import ArchiveView from "./_components/ArchiveView";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ArchivedTournaments");
  return {
    title: t("metaTitle"),
    description: t("metaDescription"),
    robots: NOINDEX,
  };
}

export default async function ArchivedTournamentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseArchiveFilters(await searchParams);
  const result = await searchArchivedTournaments(filters);
  if ("error" in result) {
    logInternalError("Archived tournaments page: search failed", result.error);
  }

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <ArchiveView
        filters={filters}
        result={"data" in result ? result.data : null}
      />
    </div>
  );
}

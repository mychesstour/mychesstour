import { redirect, notFound } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import TournamentManageClient from "@/app/[locale]/my/organizations/[orgId]/tournaments/[id]/_components/TournamentManageClient";
import { hasGlobalPermission } from "@/services/supabase/permission";
import { loadRefundablePlayers } from "@/services/refunds/part-of-fee";
import RefundPartForm from "./_components/RefundPartForm";
import { getAdminTournamentManageData } from "@/app/[locale]/my/organizations/[orgId]/tournaments/[id]/_data/getTournamentManageData";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const result = await getAdminTournamentManageData(id);

  return {
    title: result.ok ? `Admin: ${result.data.tournament.name}` : "Tournament",
    description: "Platform admin view of a tournament and its participants.",
  };
}

async function refundablePlayers(id: string, status: string) {
  if (status !== "published") return [];
  if (!(await hasGlobalPermission("platform.refund.create"))) return [];
  const players = await loadRefundablePlayers(id);
  if ("error" in players) {
    console.error(
      `/admin/tournaments/${id}: failed to load refundable players (continuing)`,
      players.error,
    );
    return [];
  }
  return players.data;
}

export default async function AdminTournamentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const result = await getAdminTournamentManageData(id);

  if (!result.ok) {
    if (result.status === 401) redirect("/auth/login");
    if (result.status === 403) redirect("/");
    notFound();
  }

  const {
    tournament,
    stats,
    participants,
    cancellationPending,
    refunds,
    chargebacks,
  } = result.data;
  const refundable = await refundablePlayers(id, tournament.status);

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <TournamentManageClient
        orgId={tournament.organization.id ?? ""}
        tournament={tournament}
        stats={stats}
        participants={participants}
        cancellationPending={cancellationPending}
        refunds={refunds}
        chargebacks={chargebacks}
        viewer="admin"
      />
      {refundable.length > 0 && (
        <RefundPartForm tournamentId={id} players={refundable} />
      )}
    </div>
  );
}

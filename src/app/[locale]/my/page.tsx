import { redirect } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { getAuthClaims } from "@/services/supabase/permission";
import { GET as listRegistrations } from "@/app/api/v1/me/registrations/route";
import { callRoute } from "@/lib/http/call-route";
import {
  listInvitationsForUser,
  type InvitationView,
} from "@/services/organizations/invitations";
import PlayerDashboardShell from "./_components/PlayerDashboardShell";
import InvitationsPanel from "./_components/InvitationsPanel";
import RegistrationsClient from "./tournaments/_components/RegistrationsClient";
import type { PlayerRegistration } from "./tournaments/types";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("MyTournaments");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

async function fetchRegistrations(): Promise<PlayerRegistration[] | null> {
  try {
    const res = await callRoute(
      listRegistrations,
      "/api/v1/me/registrations",
      {},
    );
    if (!res.ok) {
      console.error(
        `My dashboard: failed to load registrations (HTTP ${res.status})`,
      );
      return null;
    }
    const json = await res.json();
    return json.data ?? [];
  } catch (err) {
    console.error("My dashboard: failed to load registrations", err);
    return null;
  }
}

// A failure to load invitations only hides the panel; the dashboard still renders.
async function fetchInvitations(userId: string): Promise<InvitationView[]> {
  try {
    return await listInvitationsForUser(userId);
  } catch (err) {
    console.error("My dashboard: failed to load invitations", err);
    return [];
  }
}

// Personal-account dashboard home. Defaults to the My Tournaments view; Profile
// is reachable from the shared sidebar (PlayerDashboardShell).
export default async function MyDashboardPage() {
  const claims = await getAuthClaims();

  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const [registrations, invitations] = await Promise.all([
    fetchRegistrations(),
    fetchInvitations(claims.id),
  ]);

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <PlayerDashboardShell>
        <InvitationsPanel invitations={invitations} />
        <RegistrationsClient registrations={registrations} />
      </PlayerDashboardShell>
    </div>
  );
}

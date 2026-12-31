import { redirect } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { getAuthClaims } from "@/services/supabase/permission";
import { GET as listRegistrations } from "@/app/api/v1/me/registrations/route";
import { callRoute } from "@/lib/http/call-route";
import {
  listMyInvitations,
  type InvitationView,
} from "@/services/organizations/invitations";
import {
  listRescheduleForms,
  type RescheduleForm as Form,
} from "@/services/reschedules/choices";
import PlayerDashboardShell from "./_components/PlayerDashboardShell";
import InvitationsPanel from "./_components/InvitationsPanel";
import RescheduleForm from "./tournaments/_components/RescheduleForm";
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
async function fetchInvitations(): Promise<InvitationView[]> {
  try {
    return await listMyInvitations();
  } catch (err) {
    console.error("My dashboard: failed to load invitations", err);
    return [];
  }
}

async function fetchRescheduleForms(): Promise<Form[]> {
  try {
    return await listRescheduleForms();
  } catch (err) {
    console.error("My dashboard: failed to load reschedule choices", err);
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

  const [registrations, invitations, forms] = await Promise.all([
    fetchRegistrations(),
    fetchInvitations(),
    fetchRescheduleForms(),
  ]);

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <PlayerDashboardShell>
        <InvitationsPanel invitations={invitations} />
        {forms.length > 0 && (
          <div className="mx-auto flex max-w-3xl flex-col gap-3 px-6 pt-8">
            {forms.map((form) => (
              <RescheduleForm key={form.checkout_attempt_id} form={form} />
            ))}
          </div>
        )}
        <RegistrationsClient registrations={registrations} />
      </PlayerDashboardShell>
    </div>
  );
}

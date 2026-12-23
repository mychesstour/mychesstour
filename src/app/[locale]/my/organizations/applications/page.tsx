import { redirect } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { getAuthClaims } from "@/services/supabase/permission";
import { createClient } from "@/services/supabase/server";
import ApplicationsClient from "./_components/ApplicationsClient";
import type { OrgApplication } from "./types";
import {
  APPLICATIONS_EMBED,
  toApplicationSummary,
} from "@/services/organizations/application";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrgApplications");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

export default async function MyOrganizationsPage() {
  const claims = await getAuthClaims();

  if (!claims) {
    redirect(await localePath("/auth/login"));
  }

  const supabase = await createClient();
  const { data } = await supabase
    .from("organizations")
    .select(`id, name, created_at, ${APPLICATIONS_EMBED}`)
    .eq("created_by", claims.id)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });

  const applications: OrgApplication[] = (data ?? []).map(toApplicationSummary);

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <ApplicationsClient applications={applications} />
    </div>
  );
}

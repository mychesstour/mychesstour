import { redirect, notFound } from "next/navigation";
import { localePath } from "@/i18n/server";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import OrgSettingsClient from "./_components/OrgSettingsClient";
import { avatarUrl } from "@/lib/storage/avatar";
import {
  AGREEMENT_ACCEPTANCES_EMBED,
  latestAgreement,
} from "@/services/organizations/agreement";
import {
  APPLICATIONS_EMBED,
  latestApplication,
} from "@/services/organizations/application";
import type { OrgEntityType } from "@/lib/reference/org-entity";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OrgSettings");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OrgProfile {
  id: string;
  name: string;
  description: string | null;
  links: { label: string; url: string }[] | null;
  email: string | null;
  phone: string | null;
  past_tournament_refs: string | null;
  avatar_url: string | null;
  entity_type: OrgEntityType | null;
  registration_number: string | null;
  agreement_version: string | null;
}

export interface MaskedBankAccount {
  bank_name: string;
  bank_code: string;
  account_holder: string;
  account_number_last4: string;
  status: "pending" | "verified" | "rejected" | "name_mismatch";
  rejection_reason: string | null;
  verified_at: string | null;
  bank_holder_name: string | null;
}

export interface OrgDocumentSummary {
  id: string;
  doc_type: string;
  original_filename: string | null;
  created_at: string;
}

/**
 * The one place an organizer can change anything about their organization.
 *
 * Grouped rather than split across three pages because the three things an
 * owner needs after approval — the public profile, where the money goes, and
 * what was verified — are one visit's worth of work, and two of them were
 * previously unreachable from anywhere in the app.
 *
 * Gated on `org.manage` (owner). The bank account additionally requires
 * `bank_account.read`; the two are held by the same role today, but the check
 * is separate so a future role split doesn't silently widen who sees the payout
 * destination.
 */
export default async function OrganizationSettingsPage({
  params,
}: {
  params: Promise<{ orgId: string }>;
}) {
  const { orgId } = await params;

  if (!UUID_RE.test(orgId)) notFound();

  const claims = await getAuthClaims();
  if (!claims) redirect(await localePath("/auth/login"));

  const supabase = await createClient();
  const { data: canManage } = await supabase.rpc("has_org_permission", {
    p_org_id: orgId,
    p_permission: "org.update",
  });

  if (!canManage) notFound();

  const { data: canManageBank } = await supabase.rpc("has_org_permission", {
    p_org_id: orgId,
    p_permission: "bank_account.read",
  });

  const { data: org } = await supabaseAdmin
    .from("organizations")
    .select(
      `id, name, description, links, email, phone, avatar_path,
       ${APPLICATIONS_EMBED}, ${AGREEMENT_ACCEPTANCES_EMBED}`,
    )
    .eq("id", orgId)
    .is("deleted_at", null)
    .maybeSingle();

  if (!org) notFound();

  const { applications, agreements, ...profile } = org;
  const application = latestApplication(applications);
  const [{ data: bankRow }, { data: documents }] = await Promise.all([
    canManageBank
      ? supabaseAdmin
          .from("organization_bank_accounts")
          .select(
            "bank_name, bank_code, account_holder, account_number, status, rejection_reason, checked_at, bank_holder_name:chip_bank_holder_name",
          )
          .eq("organization_id", orgId)
          .eq("is_active", true)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabaseAdmin
      .from("organization_documents")
      .select("id, doc_type, original_filename, created_at")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: true }),
  ]);

  // Masked before it crosses into the client bundle, the same rule the API
  // follows: the full account number never leaves the database.
  const bankAccount: MaskedBankAccount | null = bankRow
    ? {
        bank_name: bankRow.bank_name,
        bank_code: bankRow.bank_code,
        account_holder: bankRow.account_holder,
        account_number_last4: (bankRow.account_number as string).slice(-4),
        status: bankRow.status,
        rejection_reason: bankRow.rejection_reason,
        verified_at: bankRow.status === "verified" ? bankRow.checked_at : null,
        bank_holder_name: bankRow.bank_holder_name,
      }
    : null;

  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <OrgSettingsClient
        organization={
          {
            ...profile,
            past_tournament_refs: application?.past_tournament_refs ?? null,
            entity_type: application?.entity_type ?? null,
            registration_number: application?.registration_number ?? null,
            agreement_version: latestAgreement(agreements)?.version ?? null,
            avatar_url: avatarUrl(profile.avatar_path),
          } as OrgProfile
        }
        bankAccount={bankAccount}
        registeredName={
          canManageBank ? (application?.registered_name ?? null) : null
        }
        canManageBank={canManageBank === true}
        documents={(documents ?? []) as OrgDocumentSummary[]}
      />
    </div>
  );
}

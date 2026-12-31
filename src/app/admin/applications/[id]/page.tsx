import { redirect } from "next/navigation";
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { supabaseAdmin } from "@/services/supabase/admin";
import { waitingFor } from "@/lib/bank-accounts/waiting-for";
import ApplicationDetailClient from "./_components/ApplicationDetailClient";
import {
  checkHolderName,
  type HolderNameCheck,
} from "@/services/payouts/holder-name";
import { fideNameVerified, ratingColumnsOf } from "@/lib/fide/rating";
import {
  applicationHistory,
  latestApplication,
  type ApplicationHistoryEntry,
} from "@/services/organizations/application";
import type { OrgEntityType } from "@/lib/reference/org-entity";
import { orgApplyTranslator } from "@/i18n/translator";
import { documentGuidance } from "@/lib/organizations/document-guidance";
import { loadPlanHistory } from "@/services/organizations/pricing-plan";
import PricingPlanCard from "./_components/PricingPlanCard";

export const metadata: Metadata = {
  title: "Application Review",
  description: "Review organizer application details.",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface OrgLink {
  label: string;
  url: string;
}

export type OrgLinks = OrgLink[];

export interface PlayerProfile {
  fide_id: number | null;
  fide_rating_verified: boolean;
  fide_standard_rating: number | null;
  fide_rapid_rating: number | null;
  title: string | null;
  fide_name_verified: boolean | null;
  fide_name: string | null;
}

export interface Applicant {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  created_at: string;
  players: PlayerProfile | PlayerProfile[] | null;
}

export type { OrgEntityType };

/** Masked. The full account number is never sent to the browser. */
export interface ApplicationBankAccount {
  id: string;
  is_active: boolean;
  registered_with_gateway: boolean;
  verified_at: string | null;
  waiting: string | null;
  bank_name: string;
  bank_code: string;
  account_holder: string;
  account_number_last4: string;
  status: "pending" | "verified" | "rejected" | "name_mismatch";
  rejection_reason: string | null;
  gateway_bank_holder_name: string | null;
  name_check: HolderNameCheck;
}

export interface ApplicationDocument {
  id: string;
  original_filename: string | null;
  /** Short-lived signed URL, minted server-side. Null if it couldn't be. */
  url: string | null;
}

export interface RegistrationNumberMatch {
  id: string;
  name: string;
  status: ApprovalStatus;
}

/** One submission, resubmission or review decision (#582), oldest first. */
export type ApplicationEvent = ApplicationHistoryEntry;

export interface ApplicationDetail {
  id: string;
  name: string;
  description: string | null;
  links: OrgLinks | null;
  email: string | null;
  phone: string | null;
  past_tournament_refs: string | null;
  entity_type: OrgEntityType | null;
  registration_number: string | null;
  registration_number_matches: RegistrationNumberMatch[];
  registered_name: string | null;
  status: ApprovalStatus;
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
  applicant: Applicant | null;
  bank_account: ApplicationBankAccount | null;
  documents: ApplicationDocument[];
  history: ApplicationEvent[];
}

/**
 * How long a reviewer's document links stay live. Matches the OKU review page.
 * Short on purpose: these are identity documents, and a signed URL that outlives
 * the review is a credential sitting in a browser history.
 */
const DOCUMENT_URL_TTL_SECONDS = 300;

export default async function AdminApplicationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  if (!UUID_RE.test(id)) {
    redirect("/admin/applications");
  }

  const claims = await getAuthClaims();

  if (!claims) {
    redirect("/auth/login");
  }

  const supabase = await createClient();
  const { data: isAdmin, error: permissionError } = await supabase.rpc(
    "has_global_permission",
    { p_permission: "platform.org_application.read" },
  );

  if (permissionError || !isAdmin) {
    redirect("/");
  }

  const { data, error } = await supabaseAdmin
    .from("organizations")
    .select(
      `id, name, description, links, email, phone, created_at,
       applicant:users!created_by(
         id, email, created_at,
         players!user_id(first_name, last_name, fide_id, fide_rating_verified, fide:current_fide_rating(standard, rapid, blitz), fide_player:fide_players!fide_id(name, title))
       )`,
    )
    .eq("id", id)
    .is("deleted_at", null)
    .single();

  if (error || !data) {
    redirect("/admin/applications");
  }

  const [
    { data: bankRow },
    { data: documentRows },
    { data: applicationRows },
    { data: registrationNumberMatches },
  ] = await Promise.all([
    supabaseAdmin
      .from("organization_bank_accounts")
      .select(
        "id, is_active, gateway_bank_account_id, checked_at, created_at, bank_name, bank_code, account_holder, account_number, status, rejection_reason, gateway_bank_holder_name",
      )
      .eq("organization_id", id)
      // The newest row, not the active one: rejecting an application
      // deactivates its account (#582), and the reviewer still needs to see it.
      // While an organization has an active account it is always the newest,
      // because replacing one inserts a fresh row.
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from("organization_documents")
      .select("id, storage_path, original_filename")
      .eq("organization_id", id)
      .order("created_at", { ascending: true }),
    // Every submission and decision, so an earlier rejection is still visible
    // after the applicant amends and resubmits (#582).
    supabaseAdmin
      .from("organization_applications")
      .select(
        `id, status, review_note, submitted_at, reviewed_at, entity_type,
         registration_number, registered_name, past_tournament_refs,
         submitter:users!submitted_by(...players!user_id(first_name, last_name)),
         reviewer:users!reviewed_by(...players!user_id(first_name, last_name))`,
      )
      .eq("organization_id", id)
      .order("id", { ascending: true }),
    supabaseAdmin.rpc("organizations_sharing_registration_number", {
      p_org_id: id,
    }),
  ]);

  // Masked here, in the server component, so the full number never reaches the
  // client bundle — the same rule the API follows.
  const application = latestApplication(applicationRows);
  const registeredName = application?.registered_name ?? null;

  const bankAccount = bankRow
    ? {
        id: bankRow.id,
        is_active: bankRow.is_active,
        registered_with_gateway: bankRow.gateway_bank_account_id !== null,
        verified_at: bankRow.status === "verified" ? bankRow.checked_at : null,
        waiting:
          bankRow.status === "pending" && bankRow.is_active
            ? waitingFor(bankRow.created_at, new Date())
            : null,
        bank_name: bankRow.bank_name,
        bank_code: bankRow.bank_code,
        account_holder: bankRow.account_holder,
        account_number_last4: (bankRow.account_number as string).slice(-4),
        status: bankRow.status,
        rejection_reason: bankRow.rejection_reason,
        gateway_bank_holder_name: bankRow.gateway_bank_holder_name as
          | string
          | null,
        name_check: checkHolderName(
          bankRow.gateway_bank_holder_name as string | null,
          registeredName ?? (bankRow.account_holder as string),
        ),
      }
    : null;

  // The bucket is private, so a path is not a link. Each URL is signed here and
  // expires with the review session.
  const documents = await Promise.all(
    (documentRows ?? []).map(async (doc) => {
      const { data: signed } = await supabaseAdmin.storage
        .from("organization-documents")
        .createSignedUrl(doc.storage_path, DOCUMENT_URL_TTL_SECONDS);
      return {
        id: doc.id,
        original_filename: doc.original_filename,
        url: signed?.signedUrl ?? null,
      };
    }),
  );

  const [canReadPlan, canChangePlan] =
    application?.status === "approved"
      ? await Promise.all(
          [
            "platform.org_pricing_plan.read",
            "platform.org_pricing_plan.update",
          ].map(
            async (p_permission) =>
              (await supabase.rpc("has_global_permission", { p_permission }))
                .data === true,
          ),
        )
      : [false, false];
  const plans = canReadPlan ? await loadPlanHistory(id) : null;

  const applicantProfile = data.applicant?.players ?? null;
  const applicant: Applicant | null = data.applicant
    ? {
        id: data.applicant.id,
        email: data.applicant.email,
        created_at: data.applicant.created_at,
        first_name: applicantProfile?.first_name ?? "",
        last_name: applicantProfile?.last_name ?? "",
        players: applicantProfile
          ? {
              fide_id: applicantProfile.fide_id,
              fide_rating_verified: applicantProfile.fide_rating_verified,
              fide_name_verified: fideNameVerified(applicantProfile),
              fide_name: applicantProfile.fide_player?.name ?? null,
              ...ratingColumnsOf(applicantProfile),
            }
          : null,
      }
    : null;

  return (
    <div className="bg-bg-base min-h-screen">
      <NavBar />
      <ApplicationDetailClient
        application={
          {
            ...data,
            past_tournament_refs: application?.past_tournament_refs ?? null,
            entity_type: application?.entity_type ?? null,
            registration_number: application?.registration_number ?? null,
            registration_number_matches: registrationNumberMatches ?? [],
            status: application?.status ?? "pending",
            review_note:
              application?.status === "rejected"
                ? application.review_note
                : null,
            reviewed_at: application?.reviewed_at ?? null,
            applicant,
            registered_name: registeredName,
            bank_account: bankAccount,
            documents,
            history: applicationHistory(applicationRows ?? []),
          } as ApplicationDetail
        }
        guidance={
          application?.entity_type
            ? documentGuidance(
                orgApplyTranslator("en"),
                application.entity_type,
              )
            : null
        }
        pricingPlan={
          plans && (
            <PricingPlanCard
              organizationId={id}
              plans={plans}
              canChange={canChangePlan}
            />
          )
        }
      />
    </div>
  );
}

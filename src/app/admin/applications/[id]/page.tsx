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
import { ratingColumnsOf } from "@/lib/fide/rating";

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
  fide_standard_rating: number | null;
  fide_rapid_rating: number | null;
  title: string | null;
  fide_name_verified: boolean | null;
  fide_verified_name: string | null;
}

export interface Applicant {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  created_at: string;
  player_profiles: PlayerProfile | PlayerProfile[] | null;
}

export type OrgEntityType = "company" | "society" | "individual";

/** Masked. The full account number is never sent to the browser. */
export interface ApplicationBankAccount {
  id: string;
  is_active: boolean;
  registered_with_chip: boolean;
  verified_at: string | null;
  waiting: string | null;
  bank_name: string;
  bank_code: string;
  account_holder: string;
  account_number_last4: string;
  status: "pending" | "verified" | "rejected" | "name_mismatch";
  rejection_reason: string | null;
  bank_holder_name: string | null;
  name_check: HolderNameCheck;
}

export interface ApplicationDocument {
  id: string;
  doc_type: string;
  original_filename: string | null;
  /** Short-lived signed URL, minted server-side. Null if it couldn't be. */
  url: string | null;
}

/** One submission, resubmission or review decision (#582), oldest first. */
export interface ApplicationEvent {
  id: number;
  event: "submitted" | "resubmitted" | "approved" | "rejected";
  reason: string | null;
  created_at: string;
  actor: { first_name: string; last_name: string } | null;
}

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
  registered_name: string | null;
  approval_status: ApprovalStatus;
  rejection_reason: string | null;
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
      `id, name, description, links, email, phone, past_tournament_refs,
       entity_type, registration_number,
       approval_status, rejection_reason, created_at, reviewed_at,
       applicant:users!created_by(
         id, email, created_at,
         player_profiles!user_id(first_name, last_name, fide_id, fide_name_verified, fide_verified_name, fide:current_fide_rating(standard_rating, rapid_rating, blitz_rating, title))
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
    { data: historyRows },
    { data: registeredNameRow },
  ] = await Promise.all([
    supabaseAdmin
      .from("organization_bank_accounts")
      .select(
        "id, is_active, chip_bank_account_id, verified_at, created_at, bank_name, bank_code, account_holder, account_number, status, rejection_reason, bank_holder_name",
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
      .select("id, doc_type, storage_path, original_filename")
      .eq("organization_id", id)
      .order("created_at", { ascending: true }),
    // Every submission and decision, so an earlier rejection is still visible
    // after the applicant amends and resubmits (#582).
    supabaseAdmin
      .from("organization_application_events")
      .select(
        "id, event, reason, created_at, actor:users!actor_id(...player_profiles!user_id(first_name, last_name))",
      )
      .eq("organization_id", id)
      .order("created_at", { ascending: true }),
    supabaseAdmin
      .from("organization_registered_names")
      .select("registered_name")
      .eq("organization_id", id)
      .maybeSingle(),
  ]);

  // Masked here, in the server component, so the full number never reaches the
  // client bundle — the same rule the API follows.
  const registeredName =
    (registeredNameRow as { registered_name: string } | null)
      ?.registered_name ?? null;

  const bankAccount = bankRow
    ? {
        id: bankRow.id,
        is_active: bankRow.is_active,
        registered_with_chip: bankRow.chip_bank_account_id !== null,
        verified_at: bankRow.verified_at,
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
        bank_holder_name: bankRow.bank_holder_name as string | null,
        name_check: checkHolderName(
          bankRow.bank_holder_name as string | null,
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
        doc_type: doc.doc_type,
        original_filename: doc.original_filename,
        url: signed?.signedUrl ?? null,
      };
    }),
  );

  const applicantProfile = data.applicant?.player_profiles ?? null;
  const applicant: Applicant | null = data.applicant
    ? {
        id: data.applicant.id,
        email: data.applicant.email,
        created_at: data.applicant.created_at,
        first_name: applicantProfile?.first_name ?? "",
        last_name: applicantProfile?.last_name ?? "",
        player_profiles: applicantProfile
          ? {
              fide_id: applicantProfile.fide_id,
              fide_name_verified: applicantProfile.fide_name_verified,
              fide_verified_name: applicantProfile.fide_verified_name,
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
            applicant,
            registered_name: registeredName,
            bank_account: bankAccount,
            documents,
            history: historyRows ?? [],
          } as ApplicationDetail
        }
      />
    </div>
  );
}

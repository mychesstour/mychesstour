import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import {
  sendCancellationReviewEmail,
  sendTournamentCancellationEmail,
} from "@/services/email/email";
import { formatRinggit, parseSentinel } from "@/services/payouts/format";
import {
  PURGE_PROFILE,
  TOURNAMENTS_LIST_TAG,
  tournamentTag,
} from "@/lib/tournaments/cache-tags";
import { revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { afterResponse } from "@/lib/http/after-response";
import { syncPrizeFundingRequests } from "@/services/prizes/funding-requests";
import { queuePrizePoolReturn } from "@/services/prizes/returns";
import { withAuditContext } from "@/services/supabase/audit-context";
import {
  addRecipient,
  recipientLocale,
  type EmailRecipient,
} from "@/services/email/recipients";
import type { Enums } from "@/services/supabase/database";
import {
  loadParticipantRecipientsFor,
  nameForRecipient,
} from "@/services/email/participant-recipients";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Registration states that still represent an active spot in the tournament and
// therefore warrant a cancellation notice. Players whose registration already
// failed, expired, or was forfeited are intentionally excluded.
const NOTIFIABLE_STATUSES: Enums<"registration_status">[] = [
  "confirmed",
  "pending_payment",
];

// Emails every player with an active registration that the tournament has been
// cancelled. Best-effort: a failure to load recipients or send an email is
// logged but never fails the cancellation, which has already been committed.
async function notifyRegisteredPlayers(
  tournamentId: string,
  tournamentName: string,
): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("registrations")
    .select(
      "player_id, payment:payments!current_payment_id(payer:users!user_id(email, locale, ...player_profiles!user_id(first_name)))",
    )
    .eq("tournament_id", tournamentId)
    .in("status", NOTIFIABLE_STATUSES);

  if (error) {
    console.error(
      `Failed to load registrations for cancelled tournament ${tournamentId}:`,
      error,
    );
    return;
  }

  const registrations = data;
  const contactsById = await loadParticipantRecipientsFor(
    registrations.flatMap((r) => (r.player_id ? [r.player_id] : [])),
  );
  if (!contactsById) return;

  const sends: Promise<unknown>[] = [];
  for (const registration of registrations) {
    const contacts = registration.player_id
      ? contactsById.get(registration.player_id)
      : undefined;
    if (!contacts) continue;
    const recipients = new Map(contacts.recipients);
    addRecipient(
      recipients,
      registration.payment?.payer?.email,
      registration.payment?.payer?.first_name,
      registration.payment?.payer?.locale,
    );
    for (const recipient of recipients.values()) {
      sends.push(
        sendTournamentCancellationEmail(recipient.email, {
          recipientName: recipient.name,
          tournamentName,
          aboutPlayer: nameForRecipient(contacts, recipient),
        }, recipient.locale),
      );
    }
  }

  const results = await Promise.allSettled(sends);
  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed > 0) {
    console.error(
      `Failed to send ${failed}/${sends.length} cancellation email(s) for tournament ${tournamentId}`,
    );
  }
}

// Roles that grant access to cancel a tournament — the same owner/admin gate
// enforced when a cancellation request is filed (see authorizeTournamentManager).
// These members are the ones notified of the admin's review decision.
const CANCEL_REVIEWER_ROLES = ["owner", "admin"];

// Emails the organization about the outcome of their cancellation request
// (approved or declined). Recipients are the owner/admin members who can cancel
// tournaments, plus the organization's own contact email (organizations.email) —
// deduplicated by address so a member who shares the org email isn't notified
// twice. Best-effort: any failure to load recipients or send an email is logged
// but never fails the review.
async function notifyCancellationReviewers(
  organizationId: string,
  params: {
    tournamentName: string;
    approved: boolean;
    rejectionReason?: string;
  },
): Promise<void> {
  const [membersRes, orgRes] = await Promise.all([
    supabaseAdmin
      .from("organization_memberships")
      .select("user:users(email, locale, ...player_profiles!user_id(first_name)), roles!inner(name)")
      .eq("organization_id", organizationId),
    supabaseAdmin
      .from("organizations")
      .select("name, email")
      .eq("id", organizationId)
      .single(),
  ]);

  if (membersRes.error) {
    console.error(
      `Failed to load members for cancellation review (org ${organizationId}):`,
      membersRes.error,
    );
    return;
  }

  // Deduplicate recipients by lowercased email. Owner/admin members are added
  // first (keyed by their name); the org contact email is added only if no
  // member already covers that address.
  const recipients = new Map<string, EmailRecipient>();
  let ownerLocale = recipientLocale(null);

  for (const m of membersRes.data) {
    if (!m.roles || !CANCEL_REVIEWER_ROLES.includes(m.roles.name)) continue;
    const locale = recipientLocale(m.user?.locale);
    if (m.roles.name === "owner") ownerLocale = locale;
    const email = m.user?.email;
    if (!email) continue;
    recipients.set(email.toLowerCase(), {
      email,
      name: m.user?.first_name ?? "",
      locale,
    });
  }

  const org = orgRes.data as { name: string | null; email: string | null } | null;
  if (org?.email && !recipients.has(org.email.toLowerCase())) {
    recipients.set(org.email.toLowerCase(), {
      email: org.email,
      name: org.name ?? "",
      locale: ownerLocale,
    });
  }

  const results = await Promise.allSettled(
    [...recipients.values()].map((r) =>
      sendCancellationReviewEmail(r.email, {
        recipientName: r.name,
        tournamentName: params.tournamentName,
        approved: params.approved,
        rejectionReason: params.rejectionReason,
      }, r.locale),
    ),
  );

  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed > 0) {
    console.error(
      `Failed to send ${failed}/${recipients.size} cancellation review email(s) for org ${organizationId}`,
    );
  }
}

// review_tournament_cancellation refuses approval once organizer money has left,
// because the refunds would then be unfundable. Its detail is either
// "<n> cents paid out, <m> cents short of the refunds" or "a payout is being sent".
function payoutBlockMessage(detail: string): string {
  const paid = detail.match(/^(\d+) cents paid out, (\d+) cents short of the refunds$/);
  if (paid) {
    const shortfall = Number(paid[2]);
    return (
      `${formatRinggit(Number(paid[1]))} has already been paid out to the organizer` +
      (shortfall > 0
        ? `, so refunding every player would be ${formatRinggit(shortfall)} short.`
        : ".") +
      " Recover the payout before approving this cancellation."
    );
  }
  if (detail.startsWith("a payout is being sent")) {
    return "A payout to the organizer is being sent. Wait for it to settle before approving this cancellation.";
  }
  return "A payout has already been sent for this tournament, so it can't be cancelled yet.";
}

async function checkAdminAccess(
  supabase: Awaited<ReturnType<typeof createClient>>,
) {
  const claims = await getAuthClaims();
  if (!claims) {
    return { user: null, isAdmin: false, error: null };
  }
  const { data: isAdmin, error } = await supabase.rpc("has_global_permission", {
    p_permission: "platform.tournament_cancellation.review",
  });
  return { user: claims, isAdmin: !!isAdmin, error };
}

// Admin approves/rejects an organizer's tournament cancellation request.
// Approve flips the tournament to 'cancelled' and queues a pending refund for
// every confirmed player atomically (via the RPC). The refunds are sent to CHIP
// by the refund sweep (POST /api/v1/cron/refunds, #496), not here: for a large
// tournament the fan-out could outlast this request's time limit.
async function handlePatch(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid request ID" } },
      { status: 400 },
    );
  }

  const supabase = await createClient();
  const {
    user,
    isAdmin,
    error: permissionError,
  } = await checkAdminAccess(supabase);

  if (!user) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
      { status: 401 },
    );
  }

  if (permissionError) {
    return internalErrorResponse(
      "PATCH /api/v1/admin/tournament-cancellations/[id]: permissionError",
      permissionError,
    );
  }

  if (!isAdmin) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "Admin access required" } },
      { status: 403 },
    );
  }

  let body: { action?: string; rejection_reason?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid request body" } },
      { status: 400 },
    );
  }

  const { action, rejection_reason } = body;

  if (action !== "approve" && action !== "reject") {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "action must be 'approve' or 'reject'",
        },
      },
      { status: 400 },
    );
  }

  if (
    action === "reject" &&
    (typeof rejection_reason !== "string" || !rejection_reason.trim())
  ) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "rejection_reason must be a non-empty string when rejecting",
        },
      },
      { status: 400 },
    );
  }

  const { data, error } = await supabaseAdmin.rpc(
    "review_tournament_cancellation",
    {
      p_request_id: id,
      p_reviewer_id: user.id,
      p_action: action,
      p_rejection_reason: action === "reject" ? rejection_reason!.trim() : null,
    },
  );

  if (error) {
    if (error.code === "P0002") {
      return NextResponse.json(
        {
          error: {
            code: "NOT_FOUND",
            message: "Cancellation request not found",
          },
        },
        { status: 404 },
      );
    }
    const blocked = parseSentinel(error.message);
    if (
      error.code === "P0001" &&
      blocked?.sentinel === "CANCELLATION_BLOCKED_BY_PAYOUT"
    ) {
      return NextResponse.json(
        {
          error: {
            code: "PAYOUT_ALREADY_SENT",
            message: payoutBlockMessage(blocked.detail),
          },
        },
        { status: 409 },
      );
    }
    if (error.code === "P0001") {
      return NextResponse.json(
        {
          error: {
            code: "CONFLICT",
            message: "This cancellation request has already been reviewed",
          },
        },
        { status: 409 },
      );
    }
    return internalErrorResponse(
      "PATCH /api/v1/admin/tournament-cancellations/[id]: error",
      error,
    );
  }

  const tournamentId = (data as { tournament_id: string }).tournament_id;
  const { data: t } = await supabaseAdmin
    .from("tournaments")
    .select("slug, name, organization_id")
    .eq("id", tournamentId)
    .single();
  const tournamentName = t?.name ?? "your tournament";

  // On approval the tournament left the public 'published' listing; drop it
  // from the caches so it disappears from the browse list and its detail page,
  // and tell registered players that their tournament is off. Their refunds
  // follow from the sweep, which waits out a grace period so this notice goes
  // out before any "refund completed" email.
  if (action === "approve") {
    revalidateTag(TOURNAMENTS_LIST_TAG, PURGE_PROFILE);
    if (t?.slug) revalidateTag(tournamentTag(t.slug), PURGE_PROFILE);

    // A platform-distributed pool stops collecting: every open sponsor link is
    // withdrawn (and its CHIP purchase cancelled), and money already paid in is
    // queued to go back to the funders (docs/wiki/prize-flow.md).
    const funding = await syncPrizeFundingRequests(tournamentId, null);
    if (funding.error) {
      console.error(
        `Cancellation of tournament ${tournamentId}: failed to withdraw its prize-funding requests`,
        funding.error.message,
      );
    }
    const returned = await queuePrizePoolReturn(tournamentId);
    if ("error" in returned) {
      console.error(
        `Cancellation of tournament ${tournamentId}: failed to queue the prize pool return; the daily run retries it`,
        returned.error.message,
      );
    }

    afterResponse(() => notifyRegisteredPlayers(tournamentId, tournamentName));
  }

  // Notify the organization members who can cancel tournaments of the review
  // outcome — for both approvals and rejections.
  if (t?.organization_id) {
    const organizationId = t.organization_id;
    afterResponse(() =>
      notifyCancellationReviewers(organizationId, {
        tournamentName,
        approved: action === "approve",
        rejectionReason:
          action === "reject" ? rejection_reason!.trim() : undefined,
      }),
    );
  }

  return NextResponse.json({ data }, { status: 200 });
}

export const PATCH = withAuditContext("admin.tournament-cancellation.review", handlePatch);

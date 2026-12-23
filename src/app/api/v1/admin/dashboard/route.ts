import { supabaseAdmin } from "@/services/supabase/admin";
import { createClient } from "@/services/supabase/server";
import { getAuthClaims } from "@/services/supabase/permission";
import { NextRequest, NextResponse } from "next/server";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { loadStuckRefunds } from "@/services/refunds/stuck";
import { latestApplication } from "@/services/organizations/application";

const DASHBOARD_PERMISSIONS = [
  "platform.user.read",
  "platform.organization.read",
  "platform.tournament.read",
  "platform.payment.read",
  "platform.payout.read",
  "platform.refund.read",
] as const;

export async function GET(_request: NextRequest): Promise<NextResponse> {
  const claims = await getAuthClaims();

  if (!claims) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
      { status: 401 },
    );
  }

  const supabase = await createClient();
  const checks = await Promise.all(
    DASHBOARD_PERMISSIONS.map((permission) =>
      supabase.rpc("has_global_permission", { p_permission: permission }),
    ),
  );
  const permissionError = checks.find((check) => check.error)?.error ?? null;
  const isAdmin = checks.every((check) => check.data === true);

  if (permissionError) {
    return internalErrorResponse(
      "GET /api/v1/admin/dashboard: permissionError",
      permissionError,
    );
  }

  if (!isAdmin) {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "Admin access required" } },
      { status: 403 },
    );
  }

  const [
    { count: userCount, error: userError },
    { data: orgStatusRows, error: orgError },
    { data: tournamentStatusRows, error: tourError },
    { count: totalRegistrations, error: regError },
    { data: payoutRows, error: payoutError },
    { data: pendingOrgs, error: pendingOrgsError },
    { data: recentTournamentRows, error: recentTourError },
    { data: stuckRefunds, error: stuckRefundsError },
  ] = await Promise.all([
    supabaseAdmin
      .from("users")
      .select("*", { count: "exact", head: true })
      .is("deleted_at", null),
    supabaseAdmin
      .from("organizations")
      .select("applications:organization_applications(id, status)")
      .is("deleted_at", null),
    supabaseAdmin.from("tournaments").select("status"),
    supabaseAdmin
      .from("registrations")
      .select("*", { count: "exact", head: true })
      .eq("status", "confirmed"),
    supabaseAdmin
      .from("tournament_payout_summary")
      .select("effective_platform_fee_cents"),
    supabaseAdmin
      .from("organizations")
      .select("id, name, email, created_at, pending:organization_applications!inner(id)")
      .eq("pending.status", "pending")
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(5),
    supabaseAdmin
      .from("tournaments")
      .select("id, name, start_date, status, max_participants, organization_id")
      .order("created_at", { ascending: false })
      .limit(5),
    loadStuckRefunds(),
  ]);

  // Not fatal: the rest of the dashboard is still worth showing. null tells the
  // page it couldn't check, which it says out loud rather than showing zero.
  if (stuckRefundsError) {
    console.error(
      "GET /api/v1/admin/dashboard: failed to count stuck refunds",
      stuckRefundsError,
    );
  }

  if (userError) {
    return internalErrorResponse(
      "GET /api/v1/admin/dashboard: userError",
      userError,
    );
  }
  if (orgError) {
    return internalErrorResponse(
      "GET /api/v1/admin/dashboard: orgError",
      orgError,
    );
  }
  if (tourError) {
    return internalErrorResponse(
      "GET /api/v1/admin/dashboard: tourError",
      tourError,
    );
  }
  if (regError) {
    return internalErrorResponse(
      "GET /api/v1/admin/dashboard: regError",
      regError,
    );
  }
  if (payoutError) {
    return internalErrorResponse(
      "GET /api/v1/admin/dashboard: payoutError",
      payoutError,
    );
  }
  if (pendingOrgsError) {
    return internalErrorResponse(
      "GET /api/v1/admin/dashboard: pendingOrgsError",
      pendingOrgsError,
    );
  }
  if (recentTourError) {
    return internalErrorResponse(
      "GET /api/v1/admin/dashboard: recentTourError",
      recentTourError,
    );
  }

  const allOrgStatuses = (orgStatusRows ?? []).map(
    (o) => latestApplication(o.applications)?.status,
  );
  const pendingOrgCount = allOrgStatuses.filter((s) => s === "pending").length;
  const approvedOrgCount = allOrgStatuses.filter((s) => s === "approved").length;
  const rejectedOrgCount = allOrgStatuses.filter((s) => s === "rejected").length;

  const allTournamentStatuses = tournamentStatusRows ?? [];
  const publishedCount = allTournamentStatuses.filter(
    (t) => t.status === "published",
  ).length;
  const draftCount = allTournamentStatuses.filter(
    (t) => t.status === "draft",
  ).length;
  const cancelledCount = allTournamentStatuses.filter(
    (t) => t.status === "cancelled",
  ).length;

  const platformRevenueCents = (payoutRows ?? []).reduce(
    (sum, row) =>
      sum + (row.effective_platform_fee_cents ?? 0),
    0,
  );

  const recentTours = recentTournamentRows ?? [];
  const recentIds = recentTours.map((t) => t.id);
  const orgIds = [
    ...new Set(
      recentTours
        .map((t) => t.organization_id)
        .filter((id): id is string => id !== null),
    ),
  ];

  const participantCounts: Record<string, number> = {};
  const orgNameMap: Record<string, string> = {};

  if (recentIds.length > 0) {
    const [{ data: recentRegs, error: recentRegsError }, { data: orgs, error: orgsError }] =
      await Promise.all([
        supabaseAdmin
          .from("registrations")
          .select("tournament_id")
          .in("tournament_id", recentIds)
          .eq("status", "confirmed"),
        orgIds.length > 0
          ? supabaseAdmin
              .from("organizations")
              .select("id, name")
              .in("id", orgIds)
          : Promise.resolve({ data: [], error: null }),
      ]);

    if (recentRegsError) {
      return internalErrorResponse(
        "GET /api/v1/admin/dashboard: recentRegsError",
        recentRegsError,
      );
    }
    if (orgsError) {
      return internalErrorResponse(
        "GET /api/v1/admin/dashboard: orgsError",
        orgsError,
      );
    }

    for (const reg of recentRegs ?? []) {
      participantCounts[reg.tournament_id] =
        (participantCounts[reg.tournament_id] ?? 0) + 1;
    }

    for (const org of orgs ?? []) {
      orgNameMap[org.id] = org.name;
    }
  }

  return NextResponse.json(
    {
      data: {
        stats: {
          total_users: userCount ?? 0,
          organizations: {
            total: allOrgStatuses.length,
            pending: pendingOrgCount,
            approved: approvedOrgCount,
            rejected: rejectedOrgCount,
          },
          tournaments: {
            total: allTournamentStatuses.length,
            published: publishedCount,
            draft: draftCount,
            cancelled: cancelledCount,
          },
          total_registrations: totalRegistrations ?? 0,
          platform_revenue_cents: platformRevenueCents,
        },
        // Refunds still owed that nothing is moving (#497); null = couldn't check.
        stuck_refunds: stuckRefunds ? stuckRefunds.length : null,
        pending_organizations: (pendingOrgs ?? []).map((o) => ({
          id: o.id,
          name: o.name,
          email: o.email,
          created_at: o.created_at,
        })),
        recent_tournaments: recentTours.map((t) => ({
          id: t.id,
          name: t.name,
          organization_name: t.organization_id
            ? (orgNameMap[t.organization_id] ?? null)
            : null,
          start_date: t.start_date,
          status: t.status,
          current_participants: participantCounts[t.id] ?? 0,
          max_participants: t.max_participants,
        })),
      },
    },
    { status: 200 },
  );
}

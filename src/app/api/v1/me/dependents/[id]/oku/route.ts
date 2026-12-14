import { NextRequest, NextResponse } from "next/server";
import { removeOkuDocument, submitOkuDocument } from "@/services/oku/document";
import { resolveDependentForCaller } from "@/services/guardianship/resolve-dependent";
import { withAuditContext } from "@/services/supabase/audit-context";
import { agedOutResponse } from "@/services/guardianship/aged-out-response";
import { withRequestLocale } from "@/i18n/api-locale";

type RouteContext = { params: Promise<{ id: string }> };

async function handlePost(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { id } = await context.params;
  const route = "POST /api/v1/me/dependents/[id]/oku";
  const resolved = await resolveDependentForCaller(id, route);
  if (!resolved.ok) return resolved.response;
  const agedOut = agedOutResponse(resolved.dependent);
  if (agedOut) return agedOut;
  return submitOkuDocument(request, {
    actorId: resolved.guardianId,
    subjectId: resolved.dependent.id,
    self: false,
    route,
  });
}

async function handleDelete(
  _request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { id } = await context.params;
  const route = "DELETE /api/v1/me/dependents/[id]/oku";
  const resolved = await resolveDependentForCaller(id, route);
  if (!resolved.ok) return resolved.response;
  return removeOkuDocument({
    actorId: resolved.guardianId,
    subjectId: resolved.dependent.id,
    self: false,
    route,
  });
}

export const POST = withRequestLocale(
  withAuditContext("dependent.oku.submit", handlePost),
);
export const DELETE = withRequestLocale(
  withAuditContext("dependent.oku.remove", handleDelete),
);

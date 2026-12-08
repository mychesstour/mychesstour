import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/services/supabase/admin";
import { UUID_RE } from "./authorize-org";
import { internalErrorResponse } from "@/lib/http/internal-error";

export async function tournamentInOrg(
  orgId: string,
  id: string,
  context: string,
): Promise<NextResponse | null> {
  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid tournament ID" } },
      { status: 400 },
    );
  }
  const { data, error } = await supabaseAdmin
    .from("tournaments")
    .select("id")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) {
    return internalErrorResponse(
      `${context}: failed to load tournament ${id}`,
      error,
    );
  }
  return data
    ? null
    : NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Tournament not found" } },
        { status: 404 },
      );
}

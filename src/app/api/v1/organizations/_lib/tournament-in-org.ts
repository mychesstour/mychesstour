import { createClient } from "@/services/supabase/server";
import { NextResponse } from "next/server";
import { UUID_RE } from "./authorize-org";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { errorText } from "@/i18n/api-locale";

export async function tournamentInOrg(
  orgId: string,
  id: string,
  context: string,
): Promise<NextResponse | null> {
  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: errorText("invalidTournamentId"),
        },
      },
      { status: 400 },
    );
  }
  const supabase = await createClient();
  const { data, error } = await supabase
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
        {
          error: {
            code: "NOT_FOUND",
            message: errorText("tournamentNotFound"),
          },
        },
        { status: 404 },
      );
}
